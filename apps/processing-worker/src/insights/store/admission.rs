//! Admission uses two snapshots. Pricing never holds writer locks. The second snapshot
//! validates the original sponsor again and installs all attempts or none of them.

use std::collections::BTreeSet;

use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

use super::{CONFIG, Next, Publication, Result, balance, writer};
use crate::insights::{Error, material};

pub(in crate::insights) struct Target {
    pub(in crate::insights) scope: String,
    pub(in crate::insights) member: Uuid,
    pub(in crate::insights) binding: String,
    pub(in crate::insights) maximum: i64,
}

pub(super) async fn candidate(tx: &Transaction<'_>, ceiling: i64) -> Result<Next> {
    // A confirmed rebuild covers every target. An OCR request may have joined
    // the same publication while its administrator was waiting for analysis.
    let row = tx
        .query_opt(
            "SELECT r.id, r.game_title_id, r.artifact_id, r.operation = 'rebuild',
           EXISTS (SELECT 1 FROM series_insight_readings p
                   JOIN series_insight_attempts t ON t.id=p.attempt_id
                   JOIN series_insight_batches b ON b.id=t.batch_id
                   WHERE p.artifact_id=r.artifact_id AND t.status='succeeded' AND b.config_key=$1)
         FROM series_insight_requests r
         JOIN series_analysis_title_states s USING (game_title_id)
         JOIN series_insight_controls c USING (game_title_id)
         JOIN game_titles g ON g.id=r.game_title_id
         JOIN momo_login_accounts a ON a.id=r.requested_by
         WHERE r.status='ready' AND r.artifact_id=s.current_artifact_id
           AND c.enabled AND c.config_key=$1 AND g.layout_family='momotetsu_2'
           AND a.login_enabled AND (r.operation='ocr' OR a.role IN ('admin','operator'))
           AND NOT EXISTS (SELECT 1 FROM series_insight_batches b
                           WHERE b.game_title_id=r.game_title_id AND b.status IN ('preparing','running'))
         ORDER BY (r.operation='rebuild') DESC, r.created_at, r.id LIMIT 1",
            &[&CONFIG],
        )
        .await?;
    let Some(item) = row else {
        return Ok(Next::Idle);
    };
    let plan = Publication {
        anchor: item.try_get(0)?,
        title: item.try_get(1)?,
        artifact: item.try_get(2)?,
        rebuild: item.try_get(3)?,
    };
    // Only full rebuilds and publications without readings have an exact size
    // before preparing bindings. Never reject a fill on its full roster cost.
    let has_readings = item.try_get::<_, bool>(4)?;
    if (plan.rebuild || !has_readings)
        && let Some(count) = material::target_count(tx, plan.artifact).await?
        && count > 0
    {
        let amount = i64::from(count).checked_mul(ceiling).ok_or(Error::Bound)?;
        let available = balance(tx).await?;
        if amount > available {
            // The writer gate excludes new readings. Recheck the sponsor and
            // publication under the same locks as the ordinary admission path.
            let ids = sponsors(tx, plan).await?;
            if !ids.is_empty() && material::current(tx, plan.artifact).await? {
                record(tx, plan, &ids, count, amount, Some(available)).await?;
            }
            return Ok(Next::Progress);
        }
    }
    Ok(Next::Plan(plan))
}

async fn sponsors(tx: &Transaction<'_>, plan: Publication) -> Result<Vec<Uuid>> {
    // Intake and publication lock the title before making requests ready. At READ
    // COMMITTED a query waiting for that lock cannot see their newly committed rows.
    // Hold the publication here and collect sponsors in a fresh statement snapshot.
    let publication = tx
        .query_opt(
            "SELECT 1 FROM series_analysis_title_states
             WHERE game_title_id=$1 AND current_artifact_id=$2 FOR SHARE",
            &[&plan.title, &plan.artifact],
        )
        .await?;
    super::recovery::retire(tx).await?;
    if publication.is_none() {
        return Ok(Vec::new());
    }
    let rows = tx.query(
        "SELECT r.id FROM series_insight_requests r
         JOIN series_insight_controls c USING (game_title_id)
         JOIN game_titles g ON g.id=r.game_title_id
         JOIN momo_login_accounts a ON a.id=r.requested_by
         WHERE r.status='ready' AND r.game_title_id=$1 AND r.artifact_id=$2
           AND c.enabled AND c.config_key=$3
           AND g.layout_family='momotetsu_2' AND a.login_enabled
           AND (r.operation='ocr' OR a.role IN ('admin','operator'))
           AND (r.operation='rebuild')=$4 AND (NOT $4 OR r.id=$5)
           AND ($4 OR NOT EXISTS (SELECT 1 FROM series_insight_requests q
                 WHERE q.game_title_id=$1 AND q.artifact_id=$2 AND q.status='ready' AND q.operation='rebuild'))
           AND NOT EXISTS (SELECT 1 FROM series_insight_batches
                           WHERE game_title_id=$1 AND status IN ('preparing','running'))
           AND NOT EXISTS (SELECT 1 FROM series_insight_attempts WHERE artifact_id=$2 AND status='unknown')
         ORDER BY r.id FOR UPDATE OF r FOR SHARE OF c,g,a",
        &[&plan.title,&plan.artifact,&CONFIG,&plan.rebuild,&plan.anchor],
    ).await?;
    let ids = rows
        .iter()
        .map(|r| r.try_get(0))
        .collect::<std::result::Result<Vec<Uuid>, _>>()?;
    Ok(if ids.contains(&plan.anchor) {
        ids
    } else {
        Vec::new()
    })
}

pub(in crate::insights) async fn reject(
    client: &mut Client,
    plan: Publication,
    code: &str,
) -> Result<()> {
    let tx = writer(client).await?;
    let ids = sponsors(&tx, plan).await?;
    tx.execute(
        "WITH changed AS (
           UPDATE series_insight_requests SET status='failed', reason_code=$2, updated_at=clock_timestamp()
            WHERE id=ANY($1) RETURNING id,game_title_id)
         INSERT INTO series_insight_events(id,game_title_id,request_id,code)
          SELECT gen_random_uuid(),game_title_id,id,$2 FROM changed",
        &[&ids,&code]
    ).await?;
    Ok(tx.commit().await?)
}

async fn without_reusable(
    tx: &Transaction<'_>,
    plan: Publication,
    targets: &mut Vec<Target>,
) -> Result<()> {
    if !plan.rebuild {
        let rows = tx
            .query(
                "SELECT a.scope_key, a.member_id, a.binding FROM series_insight_readings r
             JOIN series_insight_attempts a ON a.id=r.attempt_id
             JOIN series_insight_batches b ON b.id=a.batch_id
             WHERE a.status='succeeded' AND r.artifact_id=$1 AND b.config_key=$2",
                &[&plan.artifact, &CONFIG],
            )
            .await?;
        let mut reusable = BTreeSet::new();
        for row in &rows {
            reusable.insert((
                row.try_get::<_, &str>(0)?,
                row.try_get::<_, Uuid>(1)?,
                row.try_get::<_, &str>(2)?,
            ));
        }
        targets.retain(|t| !reusable.contains(&(t.scope.as_str(), t.member, t.binding.as_str())));
    }
    Ok(())
}

async fn confirmed(
    tx: &Transaction<'_>,
    ids: &[Uuid],
    count: i32,
    amount: i64,
) -> Result<Vec<Uuid>> {
    tx.execute(
        "WITH changed AS (
            UPDATE series_insight_requests SET status='reconfirm', reason_code='estimate_exceeded',
                   updated_at=clock_timestamp()
             WHERE id=ANY($1) AND (max_targets < $2 OR max_micros < $3) RETURNING id,game_title_id)
         INSERT INTO series_insight_events(id,game_title_id,request_id,code)
         SELECT gen_random_uuid(),game_title_id,id,'estimate_exceeded' FROM changed",
        &[&ids, &count, &amount],
    )
    .await?;
    Ok(tx
        .query(
            "SELECT id FROM series_insight_requests WHERE id=ANY($1) AND status='ready'",
            &[&ids],
        )
        .await?
        .iter()
        .map(|r| r.try_get(0))
        .collect::<std::result::Result<Vec<_>, _>>()?)
}

pub(in crate::insights) async fn admit(
    client: &mut Client,
    plan: Publication,
    mut targets: Vec<Target>,
) -> Result<()> {
    let tx = writer(client).await?;
    let ids = sponsors(&tx, plan).await?;
    if ids.is_empty() || !material::current(&tx, plan.artifact).await? {
        return Ok(tx.commit().await?);
    }
    without_reusable(&tx, plan, &mut targets).await?;
    let count = i32::try_from(targets.len()).map_err(|_overflow| Error::Bound)?;
    let amount = targets
        .iter()
        .try_fold(0_i64, |sum, t| sum.checked_add(t.maximum))
        .ok_or(Error::Bound)?;
    let short = if amount > 0 {
        Some(balance(&tx).await?).filter(|v| *v < amount)
    } else {
        None
    };
    if let Some(batch) = record(&tx, plan, &ids, count, amount, short).await? {
        reserve(&tx, batch, &targets).await?;
    }
    Ok(tx.commit().await?)
}

/// Return a batch only when it needs attempts reserved before this commit.
async fn record(
    tx: &Transaction<'_>,
    plan: Publication,
    ids: &[Uuid],
    count: i32,
    amount: i64,
    short: Option<i64>,
) -> Result<Option<Uuid>> {
    let admitted = confirmed(tx, ids, count, amount).await?;
    if admitted.is_empty() {
        return Ok(None);
    }
    let mode = if plan.rebuild { "rebuild" } else { "fill" };
    let (status, code) = match (count, short) {
        (0, _) => ("succeeded", "already_covered"),
        (_, Some(_)) => ("insufficient", "budget_insufficient"),
        (_, None) => ("preparing", "batch_reserved"),
    };
    let batch: Uuid = tx.query_one(
        "INSERT INTO series_insight_batches(id,game_title_id,artifact_id,config_key,mode,status,
                target_count,required_micros,available_micros,finished_at)
         VALUES(gen_random_uuid(), $1,$2,$3,$4,$5,$6,$7,$8,
           CASE WHEN $5 <> 'preparing' THEN clock_timestamp() END) RETURNING id",
        &[&plan.title,&plan.artifact,&CONFIG,&mode,&status,&count,&amount,&short],
    ).await?.try_get(0)?;
    tx.execute(
        "WITH linked AS (
           UPDATE series_insight_requests SET status='attached',batch_id=$1,updated_at=clock_timestamp()
           WHERE id=ANY($2) RETURNING id,game_title_id)
         INSERT INTO series_insight_events(id,game_title_id,request_id,code)
         SELECT gen_random_uuid(),game_title_id,id,$3 FROM linked",
        &[&batch,&admitted,&code],
    ).await?;
    Ok((status == "preparing").then_some(batch))
}

async fn reserve(tx: &Transaction<'_>, batch: Uuid, targets: &[Target]) -> Result<()> {
    let scopes: Vec<_> = targets.iter().map(|t| t.scope.as_str()).collect();
    let members: Vec<_> = targets.iter().map(|t| t.member).collect();
    let bindings: Vec<_> = targets.iter().map(|t| t.binding.as_str()).collect();
    let costs: Vec<_> = targets.iter().map(|t| t.maximum).collect();
    tx.execute(
        "INSERT INTO series_insight_attempts(id,batch_id,game_title_id,artifact_id,scope_key,member_id,
           binding,month,max_micros)
         SELECT gen_random_uuid(),b.id,b.game_title_id,b.artifact_id,t.scope,t.member,t.binding,
           date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')::date,t.cost
         FROM series_insight_batches b
         CROSS JOIN unnest($2::text[],$3::uuid[],$4::text[],$5::bigint[]) t(scope,member,binding,cost)
         WHERE b.id=$1", &[&batch,&scopes,&members,&bindings,&costs],
    ).await?;
    tx.execute(
        "UPDATE series_insight_batches SET status='running' WHERE id=$1",
        &[&batch],
    )
    .await?;
    Ok(())
}
