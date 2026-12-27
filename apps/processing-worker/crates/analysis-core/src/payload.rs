use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};
use thiserror::Error;

use crate::{
    compute::{ComputedResource, ComputedResourceKind},
    contract::{DrilldownMetric, ResourceManifest, ScopeRef},
};

mod expected_rank_gap;
mod opponent;
mod outlook;
mod owner;
mod radar;
mod review;
mod schema;

pub use radar::{
    radar_basis_from_payload, radar_candidate_from_payload, radar_evaluation_from_payload,
    radar_monitoring_from_payload,
};

#[derive(Debug, Error)]
pub enum PayloadError {
    #[error("resource payload has an unsupported or malformed schema")]
    InvalidSchema,
    #[error("resource payload does not match its manifest identity")]
    IdentityMismatch,
    #[error("resource payload item count does not match its manifest")]
    ItemCountMismatch,
    #[error("resource payload numeric metadata exceeds its schema bound")]
    NumericConversion(#[from] std::num::TryFromIntError),
    #[error("resource payload identity serialization failed")]
    Serialization(#[from] serde_json::Error),
    #[error("resource payload contains an invalid internal reference")]
    ReferenceMismatch,
    #[error("artifact resource set is incomplete or internally inconsistent")]
    ResourceSetMismatch,
}

#[derive(Default)]
pub struct PayloadSetValidator {
    scopes: BTreeMap<ScopeRef, ScopeResources>,
    outlook: outlook::OutlookSet,
    title_id: Option<String>,
    achievements_seen: bool,
    achievement_members: BTreeSet<String>,
}

struct ScopeResources {
    aggregate: AggregateReferences,
    review_seen: bool,
    opponents: opponent::Reconciliation,
    drilldowns: BTreeSet<(String, String)>,
    context_match_ids: BTreeSet<String>,
    context_item_count: u64,
    context_periods: BTreeMap<String, (u64, String)>,
    pending_evidence: Vec<EvidenceReference>,
}

struct AggregateReferences {
    member_ids: BTreeSet<String>,
    item_ids: BTreeSet<String>,
    item_count: u64,
    match_count: u64,
    radar_basis: Option<(String, String)>,
    gap_status: String,
}

struct ContextReferences<'a> {
    game: crate::compute::opponent::Game,
    member_ranks: BTreeMap<&'a str, (u64, Option<f64>)>,
    focused_item_ids: BTreeSet<&'a str>,
    sequence: u64,
    played_at: &'a str,
}

/// Only bounded drilldown rows and review examples survive until their match context arrives.
struct EvidenceReference {
    match_id: String,
    sequence: u64,
    played_at: String,
    member_id: String,
    rank: u64,
    revenue_rank: Option<f64>,
}

impl EvidenceReference {
    fn from_row(
        row: &Value,
        member_id: &str,
        rank: u64,
        revenue_rank: Option<f64>,
    ) -> Result<Self, PayloadError> {
        Ok(Self {
            match_id: required_string(row.get("matchId"))?.into(),
            sequence: required_u64(row.get("matchIndex"))?,
            played_at: required_string(row.get("playedAt"))?.into(),
            member_id: member_id.into(),
            rank,
            revenue_rank,
        })
    }
}

enum ResourceReferences<'a> {
    Achievements(Box<crate::achievements::AchievementPayload>),
    OutlookSummary(Box<crate::outlook::Summary>),
    OutlookReference(Box<crate::outlook::Reference>),
    Aggregate(AggregateReferences),
    Review {
        member_ids: BTreeSet<String>,
        match_count: u64,
        evidence: Vec<EvidenceReference>,
        comparisons: &'a Value,
    },
    Drilldown {
        member_id: String,
        metric_id: String,
        gap_evidence: Option<expected_rank_gap::EvidenceReferences>,
    },
    MatchContext {
        match_id: String,
        context: ContextReferences<'a>,
    },
}

impl ScopeResources {
    fn record_context(
        &mut self,
        is_overall: bool,
        match_id: String,
        context: ContextReferences<'_>,
    ) -> Result<bool, PayloadError> {
        for evidence in self
            .pending_evidence
            .iter()
            .filter(|row| row.match_id == match_id)
        {
            let &(rank, revenue_rank) = context
                .member_ranks
                .get(evidence.member_id.as_str())
                .ok_or(PayloadError::ReferenceMismatch)?;
            if evidence.sequence != context.sequence
                || evidence.played_at != context.played_at
                || evidence.rank != rank
                || (evidence.revenue_rank.is_some() && evidence.revenue_rank != revenue_rank)
            {
                return Err(PayloadError::ReferenceMismatch);
            }
        }
        self.pending_evidence.retain(|row| row.match_id != match_id);
        if context
            .member_ranks
            .keys()
            .any(|member_id| !self.aggregate.member_ids.contains(*member_id))
            || context
                .focused_item_ids
                .iter()
                .any(|item_id| !self.aggregate.item_ids.contains(*item_id))
        {
            return Err(PayloadError::ReferenceMismatch);
        }
        if context.sequence > self.aggregate.match_count
            || self.context_match_ids.contains(&match_id)
        {
            return Err(PayloadError::ResourceSetMismatch);
        }
        self.context_item_count = self
            .context_item_count
            .checked_add(u64::try_from(context.member_ranks.len())?)
            .filter(|count| *count <= self.aggregate.item_count)
            .ok_or(PayloadError::ResourceSetMismatch)?;
        self.opponents.record(context.sequence, context.game)?;
        if u64::try_from(self.context_match_ids.len())? + 1 == self.aggregate.match_count {
            self.opponents.verify(&self.aggregate.member_ids)?;
        }
        if is_overall {
            self.context_periods.insert(
                match_id.clone(),
                (context.sequence, context.played_at.into()),
            );
        }
        Ok(self.context_match_ids.insert(match_id))
    }
}

impl PayloadSetValidator {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Binds saved source identities to the authoritative artifact title.
    #[must_use]
    pub fn for_title(game_title_id: &str) -> Self {
        Self {
            title_id: Some(game_title_id.into()),
            ..Self::default()
        }
    }

    /// Validates and records a freshly computed resource for whole-artifact reference checks.
    ///
    /// Each scope's aggregate must arrive before its dependent resources, as it does in the
    /// calculator. References are checked on arrival so per-match payload details can be dropped.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is malformed or duplicates an identity in this set.
    pub fn add_computed(&mut self, resource: &ComputedResource) -> Result<(), PayloadError> {
        let references = validate_computed_resource(resource)?;
        self.record(resource.scope.clone(), references)
    }

    /// Validates and records a re-opened manifest resource for whole-artifact reference checks.
    ///
    /// The canonical manifest order places aggregates before all dependent resources.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is malformed or duplicates an identity in this set.
    pub fn add_manifest(
        &mut self,
        resource: &ResourceManifest,
        payload: &Value,
    ) -> Result<(), PayloadError> {
        let references = validate_manifest_resource(resource, payload)?;
        self.record(resource_scope(resource).clone(), references)
    }

    /// Closes the artifact validation session and checks resource-set completeness.
    ///
    /// # Errors
    ///
    /// Returns an error when a scope is incomplete or its context item counts do not balance.
    pub fn finish(self) -> Result<(), PayloadError> {
        if !self.achievements_seen {
            return Err(PayloadError::ResourceSetMismatch);
        }
        if self.scopes.get(&ScopeRef::Overall).is_some_and(|scope| {
            !scope.aggregate.member_ids.is_empty()
                && scope.aggregate.member_ids != self.achievement_members
        }) {
            return Err(PayloadError::ResourceSetMismatch);
        }
        self.outlook
            .finish(&self.scopes, self.title_id.as_deref())?;
        for resources in self.scopes.into_values() {
            let aggregate = resources.aggregate;
            if !resources.review_seen {
                return Err(PayloadError::ResourceSetMismatch);
            }
            let expected_drilldowns = aggregate
                .member_ids
                .iter()
                .flat_map(|member_id| {
                    DrilldownMetric::ALL
                        .into_iter()
                        .map(move |metric| (member_id.clone(), String::from(metric.wire())))
                })
                .collect::<BTreeSet<_>>();
            if resources.drilldowns != expected_drilldowns
                || u64::try_from(resources.context_match_ids.len())? != aggregate.match_count
                || resources.context_item_count != aggregate.item_count
                || !resources.pending_evidence.is_empty()
            {
                return Err(PayloadError::ResourceSetMismatch);
            }
        }
        Ok(())
    }

    fn record_achievements(
        &mut self,
        scope: &ScopeRef,
        payload: &crate::achievements::AchievementPayload,
    ) -> Result<(), PayloadError> {
        if self.achievements_seen
            || *scope != ScopeRef::Overall
            || self
                .title_id
                .as_ref()
                .is_some_and(|id| *id != payload.game_title_id)
        {
            return Err(PayloadError::ResourceSetMismatch);
        }
        self.achievement_members = payload
            .summaries
            .first()
            .ok_or(PayloadError::ResourceSetMismatch)?
            .players
            .iter()
            .map(|player| player.member_id.clone())
            .collect();
        self.achievements_seen = true;
        Ok(())
    }

    fn record(
        &mut self,
        scope: ScopeRef,
        references: ResourceReferences<'_>,
    ) -> Result<(), PayloadError> {
        match references {
            ResourceReferences::Achievements(payload) => {
                return self.record_achievements(&scope, &payload);
            }
            ResourceReferences::OutlookSummary(summary) => {
                return self.outlook.add_summary(scope, *summary);
            }
            ResourceReferences::OutlookReference(reference) => {
                return self.outlook.add_reference(*reference);
            }
            ResourceReferences::Aggregate(_)
            | ResourceReferences::Review { .. }
            | ResourceReferences::Drilldown { .. }
            | ResourceReferences::MatchContext { .. } => {}
        }
        if let ResourceReferences::Aggregate(aggregate) = references {
            if self
                .scopes
                .values()
                .next()
                .is_some_and(|first| first.aggregate.radar_basis != aggregate.radar_basis)
            {
                return Err(PayloadError::ResourceSetMismatch);
            }
            return match self.scopes.entry(scope) {
                std::collections::btree_map::Entry::Vacant(entry) => {
                    entry.insert(ScopeResources {
                        aggregate,
                        review_seen: false,
                        opponents: opponent::Reconciliation::default(),
                        drilldowns: BTreeSet::new(),
                        context_match_ids: BTreeSet::new(),
                        context_item_count: 0,
                        context_periods: BTreeMap::new(),
                        pending_evidence: Vec::new(),
                    });
                    Ok(())
                }
                std::collections::btree_map::Entry::Occupied(_) => {
                    Err(PayloadError::ResourceSetMismatch)
                }
            };
        }
        let is_overall = scope == ScopeRef::Overall;
        let scope = self
            .scopes
            .get_mut(&scope)
            .ok_or(PayloadError::ResourceSetMismatch)?;
        let inserted = match references {
            ResourceReferences::Achievements(_)
            | ResourceReferences::Aggregate(_)
            | ResourceReferences::OutlookSummary(_)
            | ResourceReferences::OutlookReference(_) => {
                return Err(PayloadError::ResourceSetMismatch);
            }
            ResourceReferences::Review {
                member_ids,
                match_count,
                evidence,
                comparisons,
            } => {
                if member_ids != scope.aggregate.member_ids
                    || match_count != scope.aggregate.match_count
                {
                    return Err(PayloadError::ReferenceMismatch);
                }
                scope.opponents.claim(comparisons);
                if match_count == 0 {
                    scope.opponents.verify(&scope.aggregate.member_ids)?;
                }
                scope.pending_evidence.extend(evidence);
                !std::mem::replace(&mut scope.review_seen, true)
            }
            ResourceReferences::Drilldown {
                member_id,
                metric_id,
                gap_evidence,
            } => {
                if !scope.aggregate.member_ids.contains(&member_id) {
                    return Err(PayloadError::ReferenceMismatch);
                }
                if let Some(evidence) = gap_evidence {
                    if evidence.status != scope.aggregate.gap_status
                        || evidence.match_count != scope.aggregate.match_count
                    {
                        return Err(PayloadError::ReferenceMismatch);
                    }
                    scope.pending_evidence.extend(evidence.rows);
                }
                scope.drilldowns.insert((member_id, metric_id))
            }
            ResourceReferences::MatchContext { match_id, context } => {
                scope.record_context(is_overall, match_id, context)?
            }
        };
        inserted
            .then_some(())
            .ok_or(PayloadError::ResourceSetMismatch)
    }
}

#[cfg(test)]
pub(crate) fn validate_computed(resource: &ComputedResource) -> Result<(), PayloadError> {
    validate_computed_resource(resource).map(|_| ())
}

fn validate_computed_resource(
    resource: &ComputedResource,
) -> Result<ResourceReferences<'_>, PayloadError> {
    let item_count = u64::try_from(resource.item_count)?;
    match &resource.kind {
        ComputedResourceKind::Achievements => {
            validate_achievements(&resource.payload, &resource.scope, item_count)
        }
        ComputedResourceKind::OutlookSummary => {
            outlook::summary(&resource.payload, &resource.scope, item_count)
                .map(|value| ResourceReferences::OutlookSummary(Box::new(value)))
        }
        ComputedResourceKind::OutlookReference { member_id } => {
            outlook::reference(&resource.payload, &resource.scope, member_id, item_count)
                .map(|value| ResourceReferences::OutlookReference(Box::new(value)))
        }
        ComputedResourceKind::Aggregate => {
            validate_aggregate(&resource.payload, &resource.scope, item_count)
        }
        ComputedResourceKind::Review => {
            validate_review(&resource.payload, &resource.scope, item_count)
        }
        ComputedResourceKind::Drilldown { member_id, metric } => validate_drilldown(
            &resource.payload,
            &resource.scope,
            item_count,
            member_id,
            metric.wire(),
        ),
        ComputedResourceKind::MatchContext { match_id } => validate_match_context(
            &resource.payload,
            &resource.scope,
            item_count,
            match_id,
            &resource
                .source_match_revision
                .ok_or(PayloadError::IdentityMismatch)?
                .to_string(),
        ),
    }
}

/// Validates a staged payload against its manifest identity and count.
///
/// # Errors
///
/// Returns a bounded contract error when the payload does not match its declared resource.
pub fn validate_manifest(resource: &ResourceManifest, payload: &Value) -> Result<(), PayloadError> {
    validate_manifest_resource(resource, payload).map(|_| ())
}

fn validate_manifest_resource<'a>(
    resource: &ResourceManifest,
    payload: &'a Value,
) -> Result<ResourceReferences<'a>, PayloadError> {
    match resource {
        ResourceManifest::Achievements { common } => {
            validate_achievements(payload, &common.scope, common.item_count)
        }
        ResourceManifest::OutlookSummary { common } => {
            outlook::summary(payload, &common.scope, common.item_count)
                .map(|value| ResourceReferences::OutlookSummary(Box::new(value)))
        }
        ResourceManifest::OutlookReference { common, member_id } => {
            outlook::reference(payload, &common.scope, member_id, common.item_count)
                .map(|value| ResourceReferences::OutlookReference(Box::new(value)))
        }
        ResourceManifest::Aggregate { common } => {
            validate_aggregate(payload, &common.scope, common.item_count)
        }
        ResourceManifest::Review { common } => {
            validate_review(payload, &common.scope, common.item_count)
        }
        ResourceManifest::Drilldown {
            common,
            member_id,
            metric_id,
        } => validate_drilldown(
            payload,
            &common.scope,
            common.item_count,
            member_id,
            metric_id,
        ),
        ResourceManifest::MatchContext {
            common,
            match_id,
            source_match_revision,
        } => validate_match_context(
            payload,
            &common.scope,
            common.item_count,
            match_id,
            source_match_revision,
        ),
    }
}

const fn resource_scope(resource: &ResourceManifest) -> &ScopeRef {
    match resource {
        ResourceManifest::Achievements { common }
        | ResourceManifest::Aggregate { common }
        | ResourceManifest::Review { common }
        | ResourceManifest::OutlookSummary { common }
        | ResourceManifest::OutlookReference { common, .. }
        | ResourceManifest::Drilldown { common, .. }
        | ResourceManifest::MatchContext { common, .. } => &common.scope,
    }
}

fn validate_achievements(
    payload: &Value,
    scope: &ScopeRef,
    item_count: u64,
) -> Result<ResourceReferences<'static>, PayloadError> {
    schema::validate_achievements(payload)?;
    let parsed: crate::achievements::AchievementPayload = serde_json::from_value(payload.clone())?;
    if *scope != ScopeRef::Overall || !crate::achievements::valid_payload(&parsed) {
        return Err(PayloadError::InvalidSchema);
    }
    if u64::try_from(parsed.items.len())? != item_count {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(ResourceReferences::Achievements(Box::new(parsed)))
}

fn validate_aggregate<'a>(
    payload: &'a Value,
    scope: &ScopeRef,
    item_count: u64,
) -> Result<ResourceReferences<'a>, PayloadError> {
    schema::validate_aggregate(payload)?;
    let object = payload.as_object().ok_or(PayloadError::InvalidSchema)?;
    validate_scope(object.get("scope"), scope)?;
    let players = array(object.get("players"))?;
    let player_order = member_id_order(players)?;
    let player_ids = player_order.iter().copied().collect::<BTreeSet<_>>();
    if player_ids.len() != players.len() {
        return Err(PayloadError::InvalidSchema);
    }
    let metrics = array(object.get("metricsByPlayer"))?;
    if metrics.len() != players.len() {
        return Err(PayloadError::InvalidSchema);
    }
    let denominator_sum = metrics.iter().try_fold(0_u64, |sum, metric| {
        let metric = metric.as_object().ok_or(PayloadError::InvalidSchema)?;
        let member_id = required_string(metric.get("memberId"))?;
        if !player_ids.contains(member_id) {
            return Err(PayloadError::IdentityMismatch);
        }
        sum.checked_add(required_u64(metric.get("denominator"))?)
            .ok_or(PayloadError::InvalidSchema)
    })?;
    if denominator_sum != item_count {
        return Err(PayloadError::ItemCountMismatch);
    }
    validate_aggregate_semantics(object, &player_ids, &player_order, item_count)?;
    owner::validate(
        payload
            .get("ownerComparison")
            .ok_or(PayloadError::InvalidSchema)?,
        &player_order,
        required_u64(payload.pointer("/scope/matchCount"))?,
    )?;
    expected_rank_gap::validate_aggregate(
        payload
            .get("expectedRankGap")
            .ok_or(PayloadError::InvalidSchema)?,
        &player_order,
        required_u64(payload.pointer("/scope/matchCount"))?,
    )?;
    let radar_basis = radar::validate_aggregate(
        payload
            .get("playerRadar")
            .ok_or(PayloadError::InvalidSchema)?,
        &player_order,
        required_u64(payload.pointer("/scope/matchCount"))?,
        scope == &ScopeRef::Overall,
    )?;
    let item_ids = collect_unique_item_ids(payload)?;
    validate_member_references(payload, &player_ids)?;
    Ok(ResourceReferences::Aggregate(AggregateReferences {
        member_ids: player_ids.into_iter().map(String::from).collect(),
        item_ids,
        item_count,
        radar_basis,
        gap_status: required_string(payload.pointer("/expectedRankGap/status"))?.into(),
        match_count: required_u64(
            object
                .get("scope")
                .and_then(Value::as_object)
                .and_then(|scope_value| scope_value.get("matchCount")),
        )?,
    }))
}

fn validate_review<'a>(
    payload: &'a Value,
    scope: &ScopeRef,
    item_count: u64,
) -> Result<ResourceReferences<'a>, PayloadError> {
    schema::validate_review(payload)?;
    let object = payload.as_object().ok_or(PayloadError::InvalidSchema)?;
    validate_scope(object.get("scope"), scope)?;
    let topics = array(object.get("commonPlaybookTopics"))?;
    for topic in topics {
        if topic
            .get("playerIds")
            .and_then(Value::as_array)
            .is_none_or(|player_ids| player_ids.len() < 3)
        {
            return Err(PayloadError::InvalidSchema);
        }
    }

    let playbooks = array(object.get("playbookByPlayer"))?;
    if u64::try_from(playbooks.len())? != item_count {
        return Err(PayloadError::ItemCountMismatch);
    }
    let match_count = required_u64(payload.pointer("/scope/matchCount"))?;
    let mut members = BTreeSet::new();
    let mut evidence = Vec::new();
    for playbook in playbooks {
        let member_id = required_string(playbook.pointer("/player/memberId"))?;
        if !members.insert(member_id) {
            return Err(PayloadError::InvalidSchema);
        }
        review::validate_playbook(playbook, member_id, match_count, topics, &mut evidence)?;
    }
    if required_u64(payload.pointer("/baseline/playerCount"))? != item_count
        || required_u64(payload.pointer("/baseline/matchCount"))? != match_count
    {
        return Err(PayloadError::ItemCountMismatch);
    }
    validate_member_references(payload, &members)?;
    collect_unique_ids(topics, "topicId")?;
    collect_unique_item_ids(payload)?;
    let comparisons = payload
        .get("opponentComparisons")
        .ok_or(PayloadError::InvalidSchema)?;
    if array(Some(comparisons))?.len() != members.len() * members.len().saturating_sub(1) {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(ResourceReferences::Review {
        comparisons,
        member_ids: members.into_iter().map(String::from).collect(),
        match_count,
        evidence,
    })
}

fn validate_drilldown<'a>(
    payload: &'a Value,
    scope: &ScopeRef,
    item_count: u64,
    member_id: &str,
    metric_id: &str,
) -> Result<ResourceReferences<'a>, PayloadError> {
    let metric = schema::validate_drilldown(payload, metric_id)?;
    let object = payload.as_object().ok_or(PayloadError::InvalidSchema)?;
    validate_scope(object.get("scope"), scope)?;
    let player_value = object.get("player").ok_or(PayloadError::InvalidSchema)?;
    let player = player_value
        .as_object()
        .ok_or(PayloadError::InvalidSchema)?;
    if player.get("memberId").and_then(Value::as_str) != Some(member_id) {
        return Err(PayloadError::IdentityMismatch);
    }
    let detail_value = object.get("payload").ok_or(PayloadError::InvalidSchema)?;
    let detail = detail_value
        .as_object()
        .ok_or(PayloadError::InvalidSchema)?;
    if detail.get("kind").and_then(Value::as_str) != Some(metric.payload_kind()) {
        return Err(PayloadError::IdentityMismatch);
    }
    if matches!(
        metric,
        DrilldownMetric::RankAverageHistory | DrilldownMetric::PlayOrderRankHistory
    ) {
        let target_count = detail
            .get("summary")
            .and_then(Value::as_object)
            .and_then(|summary| summary.get("targetCount"))
            .map(Some)
            .ok_or(PayloadError::InvalidSchema)?;
        if required_u64(target_count)? != item_count {
            return Err(PayloadError::ItemCountMismatch);
        }
    }
    validate_drilldown_semantics(detail, metric, item_count)?;
    let allowed = BTreeSet::from([member_id]);
    validate_member_references(payload, &allowed)?;
    collect_unique_item_ids(payload)?;
    Ok(ResourceReferences::Drilldown {
        member_id: String::from(member_id),
        metric_id: String::from(metric_id),
        gap_evidence: if metric == DrilldownMetric::ExpectedRankGapEvidence {
            Some(expected_rank_gap::evidence_references(detail, member_id)?)
        } else {
            None
        },
    })
}

fn validate_match_context<'a>(
    payload: &'a Value,
    scope: &ScopeRef,
    item_count: u64,
    match_id: &str,
    source_match_revision: &str,
) -> Result<ResourceReferences<'a>, PayloadError> {
    schema::validate_match_context(payload)?;
    let object = payload.as_object().ok_or(PayloadError::InvalidSchema)?;
    validate_scope(object.get("scope"), scope)?;
    if object.get("matchId").and_then(Value::as_str) != Some(match_id)
        || object.get("sourceMatchRevision").and_then(Value::as_str) != Some(source_match_revision)
    {
        return Err(PayloadError::IdentityMismatch);
    }
    let match_payload = object.get("match").ok_or(PayloadError::InvalidSchema)?;
    let match_value = match_payload
        .as_object()
        .ok_or(PayloadError::InvalidSchema)?;
    let players = array(match_value.get("players"))?;
    let member_ranks = players
        .iter()
        .map(|player| {
            Ok((
                required_string(player.get("memberId"))?,
                (
                    required_u64(player.get("rank"))?,
                    player.get("revenueRank").and_then(Value::as_f64),
                ),
            ))
        })
        .collect::<Result<BTreeMap<_, _>, PayloadError>>()?;
    let player_ids = member_ranks.keys().copied().collect::<BTreeSet<_>>();
    let focused = array(match_value.get("focusedItemIds"))?;
    let focused_ids = focused
        .iter()
        .map(|item_id| {
            item_id
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or(PayloadError::InvalidSchema)
        })
        .collect::<Result<BTreeSet<_>, _>>()?;
    for player in players {
        let id = required_string(player.get("memberId"))?;
        let order = required_u64(player.get("playOrder"))?;
        if !focused_ids.contains(format!("play-order:{id}:{order}").as_str()) {
            return Err(PayloadError::ReferenceMismatch);
        }
    }
    let minimum_focused_count = players.len().saturating_mul(2);
    let maximum_focused_count = players.len().saturating_mul(12).saturating_add(1);
    if players.len() > 4
        || player_ids.len() != players.len()
        || u64::try_from(players.len())? != item_count
        || array(match_value.get("features"))?.len() > 6
        || focused.len() < minimum_focused_count
        || focused.len() > maximum_focused_count
        || focused_ids.len() != focused.len()
    {
        return Err(PayloadError::ItemCountMismatch);
    }
    let ranks = member_ranks
        .values()
        .map(|(rank, _)| rank)
        .collect::<BTreeSet<_>>();
    if ranks.len() != players.len() || required_u64(match_value.get("matchIndex"))? == 0 {
        return Err(PayloadError::InvalidSchema);
    }
    validate_member_references(payload, &player_ids)?;
    collect_unique_ids(array(match_value.get("features"))?, "featureCode")?;
    Ok(ResourceReferences::MatchContext {
        match_id: String::from(match_id),
        context: ContextReferences {
            game: opponent::game(
                players,
                usize::try_from(required_u64(match_value.get("eventIndex"))?)?,
            )?,
            member_ranks,
            focused_item_ids: focused_ids,
            sequence: required_u64(match_value.get("matchIndex"))?,
            played_at: required_string(match_value.get("playedAt"))?,
        },
    })
}

fn validate_aggregate_semantics(
    object: &Map<String, Value>,
    player_ids: &BTreeSet<&str>,
    player_order: &[&str],
    item_count: u64,
) -> Result<(), PayloadError> {
    validate_aggregate_member_sections(object, player_ids)?;
    validate_aggregate_metrics(object)?;

    for distribution in array(object.get("rankDistribution"))? {
        let distribution = distribution
            .as_object()
            .ok_or(PayloadError::InvalidSchema)?;
        validate_rank_cells(
            array(distribution.get("cells"))?,
            required_u64(distribution.get("total"))?,
        )?;
    }
    for recent in array(object.get("recentRanks"))? {
        let recent = recent.as_object().ok_or(PayloadError::InvalidSchema)?;
        let rows = array(recent.get("rows"))?;
        if required_u64(recent.get("windowSize"))?
            != u64::try_from(crate::compute::RECENT_RANK_WINDOW)?
            || required_u64(recent.get("targetCount"))? != u64::try_from(rows.len())?
        {
            return Err(PayloadError::ItemCountMismatch);
        }
    }
    let strategy_points = object
        .get("strategyScatter")
        .and_then(Value::as_object)
        .and_then(|scatter| scatter.get("points"))
        .and_then(Value::as_array)
        .ok_or(PayloadError::InvalidSchema)?;
    if u64::try_from(strategy_points.len())? != item_count {
        return Err(PayloadError::ItemCountMismatch);
    }

    for comparison in array(object.get("playOrderComparison"))? {
        let cells = comparison
            .get("cells")
            .and_then(Value::as_array)
            .ok_or(PayloadError::InvalidSchema)?;
        validate_numbered_rows(cells, "playOrder", 4)?;
    }
    for conversion in array(object.get("revenueRankConversion"))? {
        let cells = conversion
            .get("cells")
            .and_then(Value::as_array)
            .ok_or(PayloadError::InvalidSchema)?;
        if cells.len() != 16 {
            return Err(PayloadError::InvalidSchema);
        }
        let pairs = cells
            .iter()
            .filter_map(|cell| {
                Some((
                    cell.get("revenueRank")?.as_u64()?,
                    cell.get("finalRank")?.as_u64()?,
                ))
            })
            .collect::<BTreeSet<_>>();
        if pairs.len() != 16 {
            return Err(PayloadError::InvalidSchema);
        }
    }

    validate_trends(object.get("trends"), player_ids)?;
    validate_histograms(object.get("histograms"), player_ids)?;
    validate_head_to_head(object.get("headToHead"), player_ids)?;
    validate_momentum(object.get("momentumSwitch"))?;
    validate_card_shop(object.get("cardShopDestination"))?;
    validate_match_digest(object)?;
    validate_match_number_entries(object.get("matchNoInEvent"), player_order)?;
    validate_rank_analysis(object.get("rankAnalysis"), player_ids)?;
    validate_data_quality(object.get("dataQuality"), player_ids)?;
    collect_unique_ids(array(object.get("highlights"))?, "highlightId")?;
    Ok(())
}

fn validate_aggregate_member_sections(
    object: &Map<String, Value>,
    player_ids: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    for key in [
        "metricsByPlayer",
        "rankDistribution",
        "recentRanks",
        "playOrderComparison",
        "revenueRankConversion",
        "momentumSwitch",
        "cardShopDestination",
    ] {
        validate_exact_member_entries(array(object.get(key))?, player_ids)?;
    }
    for (key, nested_key) in [
        ("performanceProfiles", "entries"),
        ("assetStyleProfiles", "entries"),
    ] {
        let nested = object
            .get(key)
            .and_then(Value::as_object)
            .ok_or(PayloadError::InvalidSchema)?;
        validate_exact_member_entries(array(nested.get(nested_key))?, player_ids)?;
    }
    Ok(())
}

fn validate_aggregate_metrics(object: &Map<String, Value>) -> Result<(), PayloadError> {
    let metrics = array(object.get("metricsByPlayer"))?;
    for metric in metrics {
        let metric = metric.as_object().ok_or(PayloadError::InvalidSchema)?;
        let denominator = required_u64(metric.get("denominator"))?;
        let rank = metric
            .get("rank")
            .and_then(Value::as_object)
            .ok_or(PayloadError::InvalidSchema)?;
        validate_rank_cells(array(rank.get("distribution"))?, denominator)?;
        let play_order = metric
            .get("playOrder")
            .and_then(Value::as_object)
            .ok_or(PayloadError::InvalidSchema)?;
        let breakdown = array(play_order.get("breakdown"))?;
        validate_numbered_rows(breakdown, "playOrder", 4)?;
        if sum_field(breakdown, "matchCount")? != denominator {
            return Err(PayloadError::ItemCountMismatch);
        }
        for outcome_key in ["revenueOutcome", "destinationOutcome"] {
            let outcomes = metric
                .get(outcome_key)
                .and_then(Value::as_object)
                .ok_or(PayloadError::InvalidSchema)?;
            for outcome in outcomes.values().filter_map(Value::as_object) {
                if outcome.contains_key("rankDistribution") {
                    let target_count = required_u64(outcome.get("targetCount"))?;
                    validate_rank_cells(array(outcome.get("rankDistribution"))?, target_count)?;
                    validate_outcome_counts(outcome, target_count)?;
                }
            }
        }
    }
    Ok(())
}

fn validate_outcome_counts(
    outcome: &Map<String, Value>,
    target_count: u64,
) -> Result<(), PayloadError> {
    for key in ["winCount", "podiumCount", "lowerHalfCount"] {
        if required_u64(outcome.get(key))? > target_count {
            return Err(PayloadError::ItemCountMismatch);
        }
    }
    Ok(())
}

fn validate_rank_cells(cells: &[Value], expected_total: u64) -> Result<(), PayloadError> {
    validate_numbered_rows(cells, "rank", 4)?;
    if sum_field(cells, "count")? != expected_total {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(())
}

fn validate_numbered_rows(
    rows: &[Value],
    field: &str,
    expected_count: usize,
) -> Result<(), PayloadError> {
    let numbers = rows
        .iter()
        .filter_map(|row| row.get(field).and_then(Value::as_u64))
        .collect::<BTreeSet<_>>();
    let expected = (1..=expected_count)
        .map(u64::try_from)
        .collect::<Result<BTreeSet<_>, _>>()?;
    if rows.len() != expected_count || numbers != expected {
        return Err(PayloadError::InvalidSchema);
    }
    Ok(())
}

fn sum_field(rows: &[Value], field: &str) -> Result<u64, PayloadError> {
    rows.iter().try_fold(0_u64, |total, row| {
        total
            .checked_add(required_u64(row.get(field))?)
            .ok_or(PayloadError::InvalidSchema)
    })
}

fn validate_trends(value: Option<&Value>, player_ids: &BTreeSet<&str>) -> Result<(), PayloadError> {
    let trends = array(value)?;
    let identities = trends
        .iter()
        .filter_map(|trend| {
            Some((
                trend.get("memberId")?.as_str()?,
                trend.get("kind")?.as_str()?,
            ))
        })
        .collect::<BTreeSet<_>>();
    if trends.len() != player_ids.len().saturating_mul(5)
        || identities.len() != trends.len()
        || identities
            .iter()
            .any(|(member_id, _)| !player_ids.contains(member_id))
    {
        return Err(PayloadError::ReferenceMismatch);
    }
    Ok(())
}

fn validate_histograms(
    value: Option<&Value>,
    player_ids: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    let histograms = value
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    for histogram in histograms.values() {
        let histogram = histogram.as_object().ok_or(PayloadError::InvalidSchema)?;
        let bins = array(histogram.get("bins"))?;
        let series = array(histogram.get("series"))?;
        validate_exact_member_entries(series, player_ids)?;
        for entry in series {
            if entry
                .get("counts")
                .and_then(Value::as_array)
                .is_none_or(|counts| counts.len() != bins.len())
            {
                return Err(PayloadError::ItemCountMismatch);
            }
        }
    }
    Ok(())
}

fn validate_head_to_head(
    value: Option<&Value>,
    player_ids: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    let entries = value
        .and_then(Value::as_object)
        .and_then(|head| head.get("entries"))
        .and_then(Value::as_array)
        .ok_or(PayloadError::InvalidSchema)?;
    let pairs = entries
        .iter()
        .filter_map(|entry| {
            Some((
                entry.get("subjectMemberId")?.as_str()?,
                entry.get("opponentMemberId")?.as_str()?,
            ))
        })
        .collect::<BTreeSet<_>>();
    let expected_count = player_ids.len().saturating_mul(player_ids.len());
    if entries.len() != expected_count || pairs.len() != expected_count {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(())
}

fn validate_momentum(value: Option<&Value>) -> Result<(), PayloadError> {
    for momentum in array(value)? {
        let cells = momentum
            .get("cells")
            .and_then(Value::as_array)
            .ok_or(PayloadError::InvalidSchema)?;
        let pairs = cells
            .iter()
            .filter_map(|cell| {
                Some((
                    cell.get("previousRank")?.as_u64()?,
                    cell.get("nextRank")?.as_u64()?,
                ))
            })
            .collect::<BTreeSet<_>>();
        if cells.len() != 16 || pairs.len() != 16 {
            return Err(PayloadError::InvalidSchema);
        }
    }
    Ok(())
}

fn validate_card_shop(value: Option<&Value>) -> Result<(), PayloadError> {
    for entry in array(value)? {
        let quadrants = entry
            .get("quadrants")
            .and_then(Value::as_array)
            .ok_or(PayloadError::InvalidSchema)?;
        let kinds = quadrants
            .iter()
            .filter_map(|quadrant| quadrant.get("kind").and_then(Value::as_str))
            .collect::<BTreeSet<_>>();
        if quadrants.len() != 4 || kinds.len() != 4 {
            return Err(PayloadError::InvalidSchema);
        }
    }
    Ok(())
}

fn validate_match_digest(object: &Map<String, Value>) -> Result<(), PayloadError> {
    let scope_match_count = object
        .get("scope")
        .and_then(Value::as_object)
        .and_then(|scope| scope.get("matchCount"));
    let digest = object
        .get("matchDigest")
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let total = required_u64(digest.get("totalCount"))?;
    let shown = required_u64(digest.get("shownCount"))?;
    let hidden = required_u64(digest.get("hiddenCount"))?;
    if Some(
        digest
            .get("totalCount")
            .ok_or(PayloadError::InvalidSchema)?,
    ) != scope_match_count
        || shown.checked_add(hidden) != Some(total)
        || u64::try_from(array(digest.get("recent"))?.len())? != shown
    {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(())
}

fn validate_match_number_entries(
    value: Option<&Value>,
    player_order: &[&str],
) -> Result<(), PayloadError> {
    let entries = value
        .and_then(Value::as_object)
        .and_then(|value| value.get("entries"))
        .and_then(Value::as_array)
        .ok_or(PayloadError::InvalidSchema)?;
    let mut previous_number = None;
    for entry in entries {
        let number = entry
            .get("matchNoInEvent")
            .and_then(Value::as_i64)
            .ok_or(PayloadError::InvalidSchema)?;
        if number <= 0 || previous_number.is_some_and(|previous| previous >= number) {
            return Err(PayloadError::InvalidSchema);
        }
        previous_number = Some(number);

        let expected_category = if number <= 4 { "regular" } else { "additional" };
        if required_string(entry.get("category"))? != expected_category {
            return Err(PayloadError::InvalidSchema);
        }

        let actual_player_order = array(entry.get("players"))?
            .iter()
            .map(|player| required_string(player.get("memberId")))
            .collect::<Result<Vec<_>, _>>()?;
        if actual_player_order != player_order {
            return Err(PayloadError::ReferenceMismatch);
        }
    }
    Ok(())
}

fn validate_rank_analysis(
    value: Option<&Value>,
    player_ids: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    let analysis = value
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let crown = analysis
        .get("crownCertainty")
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let shares = array(crown.get("shares"))?;
    if !shares.is_empty() {
        validate_exact_member_entries(shares, player_ids)?;
    }
    Ok(())
}

fn validate_data_quality(
    value: Option<&Value>,
    player_ids: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    let quality = value
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let items = array(quality.get("items"))?;
    let identities = items
        .iter()
        .filter_map(|item| {
            Some((
                item.get("memberId")?.as_str()?,
                item.get("metricId")?.as_str()?,
            ))
        })
        .collect::<BTreeSet<_>>();
    if items.len() != player_ids.len().saturating_mul(8)
        || identities.len() != items.len()
        || identities
            .iter()
            .any(|(member_id, _)| !player_ids.contains(member_id))
    {
        return Err(PayloadError::ReferenceMismatch);
    }
    let summary = quality
        .get("summary")
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let status_count = ["okCount", "referenceCount", "noTargetCount"]
        .into_iter()
        .try_fold(0_u64, |total, key| {
            total
                .checked_add(required_u64(summary.get(key))?)
                .ok_or(PayloadError::InvalidSchema)
        })?;
    if status_count != u64::try_from(items.len())? {
        return Err(PayloadError::ItemCountMismatch);
    }
    Ok(())
}

fn validate_drilldown_semantics(
    detail: &Map<String, Value>,
    metric: DrilldownMetric,
    item_count: u64,
) -> Result<(), PayloadError> {
    match metric {
        DrilldownMetric::RankAverageHistory => {
            let rows = array(detail.get("matchRows"))?;
            if u64::try_from(rows.len())? != item_count {
                return Err(PayloadError::ItemCountMismatch);
            }
            let event_rows = array(detail.get("eventRows"))?;
            if sum_field(event_rows, "matchCount")? != item_count {
                return Err(PayloadError::ItemCountMismatch);
            }
        }
        DrilldownMetric::PlayOrderRankHistory => {
            let series = array(detail.get("seriesByPlayOrder"))?;
            let rows = array(detail.get("rows"))?;
            if u64::try_from(series.len())? != item_count
                || sum_field(rows, "targetCount")? != item_count
            {
                return Err(PayloadError::ItemCountMismatch);
            }
            validate_numbered_rows(rows, "playOrder", 4)?;
            for row in rows {
                validate_rank_cells(
                    array(row.get("rankDistribution"))?,
                    required_u64(row.get("targetCount"))?,
                )?;
            }
            let summary = detail
                .get("summary")
                .and_then(Value::as_object)
                .ok_or(PayloadError::InvalidSchema)?;
            let counts = array(summary.get("countsByPlayOrder"))?;
            validate_numbered_rows(counts, "playOrder", 4)?;
            if sum_field(counts, "matchCount")? != item_count {
                return Err(PayloadError::ItemCountMismatch);
            }
        }
        DrilldownMetric::ExpectedRankGapEvidence => {
            expected_rank_gap::validate_evidence(detail, item_count)?;
        }
    }
    Ok(())
}

fn validate_exact_member_entries(
    values: &[Value],
    expected: &BTreeSet<&str>,
) -> Result<(), PayloadError> {
    let actual = values
        .iter()
        .filter_map(|entry| entry.get("memberId").and_then(Value::as_str))
        .collect::<BTreeSet<_>>();
    if values.len() != expected.len() || actual != *expected {
        return Err(PayloadError::ReferenceMismatch);
    }
    Ok(())
}

fn member_id_order(players: &[Value]) -> Result<Vec<&str>, PayloadError> {
    players
        .iter()
        .map(|player| required_string(player.get("memberId")))
        .collect()
}

fn validate_member_references(value: &Value, allowed: &BTreeSet<&str>) -> Result<(), PayloadError> {
    match value {
        Value::Array(values) => values
            .iter()
            .try_for_each(|entry| validate_member_references(entry, allowed)),
        Value::Object(object) => {
            for (key, field) in object {
                if matches!(
                    key.as_str(),
                    "memberId"
                        | "subjectMemberId"
                        | "opponentMemberId"
                        | "winnerMemberId"
                        | "defaultMemberId"
                ) {
                    if !field.is_null()
                        && field
                            .as_str()
                            .is_none_or(|member_id| !allowed.contains(member_id))
                    {
                        return Err(PayloadError::ReferenceMismatch);
                    }
                } else if matches!(
                    key.as_str(),
                    "memberIds" | "playerIds" | "leaderMemberIds" | "revenueTopMemberIds"
                ) {
                    let references = field.as_array().ok_or(PayloadError::InvalidSchema)?;
                    let unique = references
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<BTreeSet<_>>();
                    if unique.len() != references.len()
                        || unique.iter().any(|member_id| !allowed.contains(member_id))
                    {
                        return Err(PayloadError::ReferenceMismatch);
                    }
                }
                validate_member_references(field, allowed)?;
            }
            Ok(())
        }
        Value::Bool(_) | Value::Null | Value::Number(_) | Value::String(_) => Ok(()),
    }
}

fn collect_unique_item_ids(value: &Value) -> Result<BTreeSet<String>, PayloadError> {
    fn collect(value: &Value, result: &mut BTreeSet<String>) -> Result<(), PayloadError> {
        match value {
            Value::Array(values) => values.iter().try_for_each(|entry| collect(entry, result)),
            Value::Object(object) => {
                if let Some(item_id) = object.get("itemId") {
                    let item_id = required_string(Some(item_id))?;
                    if !result.insert(String::from(item_id)) {
                        return Err(PayloadError::ReferenceMismatch);
                    }
                }
                object.values().try_for_each(|entry| collect(entry, result))
            }
            Value::Bool(_) | Value::Null | Value::Number(_) | Value::String(_) => Ok(()),
        }
    }

    let mut result = BTreeSet::new();
    collect(value, &mut result)?;
    Ok(result)
}

fn collect_unique_ids(values: &[Value], field: &str) -> Result<(), PayloadError> {
    let identifiers = values
        .iter()
        .filter_map(|entry| entry.get(field).and_then(Value::as_str))
        .collect::<BTreeSet<_>>();
    if identifiers.len() != values.len() {
        return Err(PayloadError::InvalidSchema);
    }
    Ok(())
}

fn validate_scope(value: Option<&Value>, expected: &ScopeRef) -> Result<(), PayloadError> {
    let scope = value
        .and_then(Value::as_object)
        .ok_or(PayloadError::InvalidSchema)?;
    let expected_value = serde_json::to_value(expected)?;
    let expected_object = expected_value
        .as_object()
        .ok_or(PayloadError::InvalidSchema)?;
    if scope
        .get("matchCount")
        .is_none_or(|match_count| match_count.as_u64().is_none())
        || scope.len() != expected_object.len() + 1
        || expected_object
            .iter()
            .any(|(key, expected_field)| scope.get(key) != Some(expected_field))
    {
        return Err(PayloadError::IdentityMismatch);
    }
    Ok(())
}

fn array(value: Option<&Value>) -> Result<&Vec<Value>, PayloadError> {
    value
        .and_then(Value::as_array)
        .ok_or(PayloadError::InvalidSchema)
}

fn required_u64(value: Option<&Value>) -> Result<u64, PayloadError> {
    value
        .and_then(Value::as_u64)
        .ok_or(PayloadError::InvalidSchema)
}

fn required_string(value: Option<&Value>) -> Result<&str, PayloadError> {
    value
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or(PayloadError::InvalidSchema)
}

#[cfg(test)]
#[expect(
    clippy::panic,
    reason = "payload mutation fixtures must abort when an expected path is absent"
)]
mod tests {
    use super::*;
    use crate::{
        compute::{DrilldownMetric, compute_all},
        model::{AnalysisInput, IncidentCounts, PlayerMatchInput},
    };

    fn fixture(contents: &str) -> Result<Value, serde_json::Error> {
        serde_json::from_str(contents)
    }

    fn input(match_count: i32) -> AnalysisInput {
        AnalysisInput {
            game_title_id: String::from("title-payload"),
            input_revision: 1,
            player_matches: (1..=match_count)
                .flat_map(|match_index| {
                    (1..=4).map(move |player| PlayerMatchInput {
                        match_id: format!("match-{match_index}"),
                        match_revision: 1,
                        played_at: format!(
                            "2026-{:02}-{:02}T00:00:00.000000Z",
                            (match_index - 1) / 28 + 1,
                            (match_index - 1).rem_euclid(28) + 1,
                        ),
                        held_event_id: format!("event-{}", (match_index - 1) / 4 + 1),
                        match_no_in_event: (match_index - 1).rem_euclid(4) + 1,
                        season_master_id: String::from("season-1"),
                        map_master_id: String::from("map-1"),
                        owner_member_id: String::from("member-1"),
                        member_id: format!("member-{player}"),
                        play_order: player,
                        rank: (player + match_index - 2).rem_euclid(4) + 1,
                        total_assets_man_yen: player * 1_000 + match_index,
                        revenue_man_yen: (5 - player) * 100 + match_index,
                        incidents: IncidentCounts {
                            destination: (player + match_index).rem_euclid(3),
                            plus_station: player,
                            minus_station: match_index.rem_euclid(2),
                            card_station: player.rem_euclid(2),
                            card_shop: (player + match_index).rem_euclid(2),
                            suri_no_ginji: i32::from(player == 4),
                        },
                    })
                })
                .collect(),
        }
    }

    fn overall_resource(
        resources: &[ComputedResource],
        kind: &ComputedResourceKind,
    ) -> ComputedResource {
        resources
            .iter()
            .find(|resource| resource.scope == ScopeRef::Overall && &resource.kind == kind)
            .cloned()
            .unwrap_or_else(|| panic!("overall resource missing: {kind:?}"))
    }

    fn remove_field(resource: &mut ComputedResource, pointer: &str, field: &str) {
        resource
            .payload
            .pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .and_then(|object| object.remove(field))
            .unwrap_or_else(|| panic!("mutation field missing: {pointer}/{field}"));
    }

    #[test]
    fn shared_payload_fixtures_match_worker_contract() {
        let aggregate = fixture(include_str!(concat!(
            "../../../../../docs/schemas/fixtures/series-analysis/",
            "aggregate-payload-v8.json"
        )));
        let review = fixture(include_str!(concat!(
            "../../../../../docs/schemas/fixtures/series-analysis/",
            "review-payload-v8.json"
        )));
        let drilldown = fixture(include_str!(concat!(
            "../../../../../docs/schemas/fixtures/series-analysis/",
            "drilldown-payload-v4.json"
        )));
        let evidence = fixture(include_str!(concat!(
            "../../../../../docs/schemas/fixtures/series-analysis/",
            "expected-rank-gap-evidence-drilldown-payload-v4.json"
        )));
        assert!(aggregate.is_ok() && review.is_ok() && drilldown.is_ok() && evidence.is_ok());
        let (Some(aggregate), Some(review), Some(drilldown), Some(evidence)) =
            (aggregate.ok(), review.ok(), drilldown.ok(), evidence.ok())
        else {
            return;
        };

        assert!(validate_aggregate(&aggregate, &ScopeRef::Overall, 0).is_ok());
        assert!(validate_review(&review, &ScopeRef::Overall, 1).is_ok());
        assert!(
            validate_drilldown(
                &drilldown,
                &ScopeRef::Overall,
                1,
                "member-1",
                "rank.averageHistory"
            )
            .is_ok()
        );
        assert!(
            validate_drilldown(
                &evidence,
                &ScopeRef::Overall,
                40,
                "member-1",
                "expectedRankGap.evidence"
            )
            .is_ok()
        );
    }

    fn assert_invalid_review_fields(replacements: impl IntoIterator<Item = (&'static str, Value)>) {
        let review: Value = serde_json::from_str(include_str!(concat!(
            "../../../../../docs/schemas/fixtures/series-analysis/",
            "review-payload-v8.json"
        )))
        .unwrap_or_else(|error| panic!("review fixture is not JSON: {error}"));
        for (path, replacement) in replacements {
            let mut changed = review.clone();
            *changed
                .pointer_mut(&format!("/playbookByPlayer/0{path}"))
                .unwrap_or_else(|| panic!("missing review field {path}")) = replacement;
            assert!(
                schema::validate_review(&changed).is_ok(),
                "portable shape: {path}"
            );
            assert!(
                matches!(
                    validate_review(&changed, &ScopeRef::Overall, 1),
                    Err(PayloadError::InvalidSchema)
                ),
                "review contradiction: {path}"
            );
        }
    }

    #[test]
    fn review_conditions_must_agree_on_the_players_finish_groups() {
        // The two destination categories imply seven podium finishes and five lower finishes.
        assert_invalid_review_fields([
            (
                "/uncompared/0",
                serde_json::json!({
                    "category":"revenue", "split":"win", "playOrder":null,
                    "positiveCount":8, "negativeCount":0, "reason":"one_sided"
                }),
            ),
            ("/uncompared/2/negativeCount", Value::from(6)),
            ("/uncompared/5/positiveCount", Value::from(3)),
            ("/uncompared/5/positiveCount", Value::from(6)),
            // The accident group still totals three but only two now involve Ginji.
            (
                "/comparisons/0/positive",
                serde_json::json!({"count":3,"ginjiOnly":2,"minusOnly":1,"both":0}),
            ),
        ]);
    }

    #[test]
    fn rust_owner_rejects_review_contradictions_accepted_by_the_portable_shape() {
        assert_invalid_review_fields([
            ("/uncompared", serde_json::json!([])),
            ("/uncompared/0/split", Value::from("podium")),
            ("/uncompared/0/reason", Value::from("one_sided")),
            ("/uncompared/0/negativeCount", Value::from(0)),
            // The two destination categories must cover all 12 matches.
            ("/uncompared/1/positiveCount", Value::from(6)),
            ("/uncompared/2/positiveCount", Value::from(1)),
            ("/uncompared/2/negativeCount", Value::from(13)),
            ("/uncompared/2/negativeCount", Value::Null),
            ("/uncompared/2/category", Value::from("accident")),
            ("/uncompared/2/category", Value::from("ginji")),
            ("/uncompared/3/playOrder", Value::from(1)),
            ("/uncompared/3/positiveCount", Value::from(0)),
            ("/uncompared/3/reason", Value::from("no_matches")),
            ("/uncompared/5/positiveCount", Value::from(12)),
            ("/primaryCard/targetCount", Value::from(2)),
            (
                "/primaryCard/conditionCoverage/distinctMatchCount",
                Value::from(9),
            ),
            (
                "/primaryCard/conditionCoverage/overlappingMatchCount",
                Value::from(1),
            ),
            (
                "/primaryCard/relatedCategories",
                serde_json::json!(["accident"]),
            ),
            (
                "/primaryCard/evidence/1/metricId",
                Value::from("playbook.driver.cardShopCount"),
            ),
            ("/comparisons/0/positive/both", Value::from(12)),
            ("/comparisons/0/split", Value::from("win")),
            ("/comparisons/0/status", Value::from("no_driver")),
            ("/comparisons/0/sharedWithRepresentative", Value::from(0)),
            ("/comparisons/0/playOrder", Value::from(2)),
            ("/comparisons/0/symptomDifference", Value::from(-0.5)),
            ("/comparisons/0/eventSupport", Value::from("small_group")),
            // One mixed pair plus a single one-sided event cannot cover both groups of 3 and 5.
            ("/comparisons/0/eventCount", Value::from(2)),
            (
                "/comparisons/0/eventSupport",
                Value::from("event_dependent"),
            ),
            ("/comparisons/0/metrics/0/minimumEffect", Value::from(0.5)),
            ("/comparisons/0/metrics/0/pairs/tied", Value::from(0)),
            ("/comparisons/0/metrics/0/withinEventEffect", Value::Null),
            (
                "/comparisons/0/metrics/0/eventDirections",
                serde_json::json!({"total": 1, "favorable": 0, "tied": 1, "unfavorable": 0}),
            ),
            // Both changes preserve delta = -1, but these counts must agree across metrics.
            (
                "/comparisons/0/metrics/1/pairs",
                serde_json::json!({"total": 14, "favorable": 0, "tied": 0, "unfavorable": 14}),
            ),
            (
                "/comparisons/0/metrics/1/withinEventPairs",
                serde_json::json!({"total": 2, "favorable": 0, "tied": 0, "unfavorable": 2}),
            ),
            ("/comparisons/0/metrics/1/effectEstimate", Value::from(-0.5)),
            ("/comparisons/0/examples/counter", Value::Null),
            (
                "/comparisons/0/examples/supporting/positive/rank",
                Value::from(4),
            ),
            (
                "/comparisons/0/examples/supporting/negative/value",
                Value::from(1),
            ),
            // The same match appears in both pairs. This keeps the reversal but changes its value.
            (
                "/comparisons/0/examples/counter/positive/value",
                Value::from(2.5),
            ),
        ]);
    }

    fn validate_with_replacement(
        resources: &[ComputedResource],
        changed: &ComputedResource,
    ) -> Result<(), PayloadError> {
        let mut validator = PayloadSetValidator::new();
        for resource in resources {
            validator.add_computed(
                if resource.scope == changed.scope && resource.kind == changed.kind {
                    changed
                } else {
                    resource
                },
            )?;
        }
        validator.finish()
    }

    #[test]
    fn swapped_turns_do_not_match_the_focused_items() {
        let resources = compute_all(&input(8));
        let mut changed = overall_resource(
            &resources,
            &ComputedResourceKind::MatchContext {
                match_id: "match-1".into(),
            },
        );
        for (path, order) in [
            ("/match/players/0/playOrder", 2),
            ("/match/players/1/playOrder", 1),
        ] {
            *changed
                .payload
                .pointer_mut(path)
                .unwrap_or_else(|| panic!("missing {path}")) = Value::from(order);
        }
        assert!(matches!(
            validate_with_replacement(&resources, &changed),
            Err(PayloadError::ReferenceMismatch)
        ));
    }

    #[test]
    fn opponent_comparisons_are_reconciled_with_saved_games() {
        let resources = compute_all(&input(8));
        let review = overall_resource(&resources, &ComputedResourceKind::Review);
        assert_eq!(
            review
                .payload
                .get("opponentComparisons")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(12)
        );
        for (path, value) in [
            (
                "/opponentComparisons/0/opponentMemberId",
                Value::from("member-3"),
            ),
            (
                "/opponentComparisons/0/metrics/0/ahead/matchCount",
                Value::from(7),
            ),
            (
                "/opponentComparisons/0/metrics/1/metricId",
                Value::from("cardShop"),
            ),
            (
                "/opponentComparisons/0/metrics/1/contrast",
                Value::from(13.0),
            ),
            (
                "/opponentComparisons/0/metrics/1/support/behind/matchIndex",
                Value::from(1),
            ),
        ] {
            let mut changed = review.clone();
            *changed
                .payload
                .pointer_mut(path)
                .unwrap_or_else(|| panic!("missing {path}")) = value;
            assert!(
                matches!(
                    validate_with_replacement(&resources, &changed),
                    Err(PayloadError::ReferenceMismatch)
                ),
                "{path}"
            );
        }
        for (path, value) in [
            ("/match/players/0/destinationCount", Value::from(99)),
            ("/match/players/0/revenueRank", Value::from(1.5)),
            ("/match/eventIndex", Value::from(3)),
        ] {
            let mut changed = overall_resource(
                &resources,
                &ComputedResourceKind::MatchContext {
                    match_id: "match-1".into(),
                },
            );
            *changed
                .payload
                .pointer_mut(path)
                .unwrap_or_else(|| panic!("missing {path}")) = value;
            assert!(
                matches!(
                    validate_with_replacement(&resources, &changed),
                    Err(PayloadError::ReferenceMismatch)
                ),
                "{path}"
            );
        }
    }

    #[test]
    fn review_examples_must_match_the_players_scoped_result() {
        let mut source = input(8);
        for row in source
            .player_matches
            .iter_mut()
            .filter(|row| row.member_id == "member-1")
        {
            // Three Ginji matches (ranks 1, 2 and 3), with top revenue only on the podium.
            row.incidents.suri_no_ginji =
                i32::from(row.held_event_id == "event-1" && row.rank <= 3);
            row.incidents.destination = 0;
            if row.rank > 2 {
                row.revenue_man_yen = 0;
            }
        }
        let resources = compute_all(&source);
        let review = overall_resource(&resources, &ComputedResourceKind::Review);
        assert!(validate_with_replacement(&resources, &review).is_ok());
        // Ginji and accident overlap and share the revenue driver.
        let mut no_overlap = review.clone();
        *no_overlap
            .payload
            .pointer_mut("/playbookByPlayer/0/primaryCard/conditionCoverage/overlappingMatchCount")
            .unwrap_or_else(|| panic!("missing coverage")) = Value::from(0);
        assert!(matches!(
            validate_computed(&no_overlap),
            Err(PayloadError::InvalidSchema)
        ));
        // The same group sizes and set intersections remain possible in general, but
        // the Ginji count in the accident group must equal the shared match count.
        let mut partial = review.clone();
        let group = partial
            .payload
            .pointer_mut("/playbookByPlayer/0/comparisons")
            .and_then(Value::as_array_mut)
            .and_then(|items| {
                items
                    .iter_mut()
                    .find(|item| item.get("category").and_then(Value::as_str) == Some("accident"))
            })
            .and_then(|comparison| comparison.get_mut("positive"))
            .unwrap_or_else(|| panic!("missing accident comparison"));
        assert_eq!(
            group,
            &serde_json::json!({"count":3,"ginjiOnly":1,"minusOnly":1,"both":1})
        );
        *group = serde_json::json!({"count":3,"ginjiOnly":0,"minusOnly":2,"both":1});
        assert!(matches!(
            validate_computed(&partial),
            Err(PayloadError::InvalidSchema)
        ));
        for field in ["rank", "value"] {
            let mut changed = review.clone();
            let current = changed
                .payload
                .pointer_mut("/playbookByPlayer/0/comparisons")
                .and_then(Value::as_array_mut)
                .and_then(|items| {
                    items
                        .iter_mut()
                        .find(|item| item.get("category").and_then(Value::as_str) == Some("ginji"))
                })
                .and_then(|item| item.pointer_mut("/examples/supporting/positive"))
                .and_then(|example| example.get_mut(field))
                .unwrap_or_else(|| panic!("missing Ginji example {field}"));
            *current = match field {
                "rank" if current.as_u64() == Some(1) => Value::from(2),
                "rank" => Value::from(1),
                _ => Value::from(1.5),
            };
            assert!(
                validate_computed(&changed).is_ok(),
                "still a supporting pair: {field}"
            );
            assert!(
                matches!(
                    validate_with_replacement(&resources, &changed),
                    Err(PayloadError::ReferenceMismatch)
                ),
                "match context: {field}"
            );
        }
    }

    #[test]
    fn complete_computed_resource_set_passes_the_shared_validator() {
        for match_count in [0, 32] {
            let resources = compute_all(&input(match_count));
            let mut validator = PayloadSetValidator::new();
            for resource in &resources {
                let result = validator.add_computed(resource);
                assert!(
                    result.is_ok(),
                    "computed payload failed for {match_count} matches: {:?}: {:?}\n{}",
                    resource.kind,
                    result.err(),
                    resource.payload,
                );
            }
            assert!(validator.finish().is_ok());
        }
    }

    #[test]
    fn gap_partitions_reconcile_means_as_well_as_counts() {
        let resources = compute_all(&input(8));
        let aggregate = overall_resource(&resources, &ComputedResourceKind::Aggregate);
        // Every mutation preserves each row's expected-minus-actual identity and all counts.
        // The first also preserves every gap; only the cross-partition means expose the error.
        for (row, fields) in [
            (
                "/expectedRankGap/items/0/levels/0/overall",
                ["expectedRank", "averageRank"],
            ),
            (
                "/expectedRankGap/items/0/levels/0/byPlayer/0",
                ["expectedRank", "averageRank"],
            ),
            ("/expectedRankGap/players/0", ["expectedRank", "meanGap"]),
        ] {
            let mut changed = aggregate.clone();
            for field in fields {
                let value = changed
                    .payload
                    .pointer_mut(&format!("{row}/{field}"))
                    .unwrap_or_else(|| panic!("gap summary field"));
                *value = Value::from(
                    value.as_f64().unwrap_or_else(|| panic!("nonempty summary")) + 0.125,
                );
            }
            assert!(
                schema::validate_aggregate(&changed.payload).is_ok(),
                "shape stays valid: {row}"
            );
            assert!(
                validate_computed(&changed).is_err(),
                "partition mismatch: {row}"
            );
        }
    }

    #[test]
    fn gap_evidence_rejects_wrong_denominators_and_references() {
        let resources = compute_all(&input(8));
        let kind = ComputedResourceKind::Drilldown {
            member_id: "member-1".into(),
            metric: DrilldownMetric::ExpectedRankGapEvidence,
        };
        let evidence = overall_resource(&resources, &kind);
        let mut unknown_member = evidence.clone();
        unknown_member.kind = ComputedResourceKind::Drilldown {
            member_id: "unknown-member".into(),
            metric: DrilldownMetric::ExpectedRankGapEvidence,
        };
        *unknown_member
            .payload
            .pointer_mut("/player/memberId")
            .unwrap_or_else(|| panic!("evidence member")) = Value::from("unknown-member");
        let mut member_validator = PayloadSetValidator::new();
        member_validator
            .add_computed(&overall_resource(
                &resources,
                &ComputedResourceKind::Aggregate,
            ))
            .unwrap_or_else(|error| panic!("valid aggregate: {error}"));
        assert!(
            matches!(
                member_validator.add_computed(&unknown_member),
                Err(PayloadError::ReferenceMismatch)
            ),
            "reject unknown players before buffering their evidence"
        );
        for (pointer, value) in [
            ("/payload/summary/matchCount", Value::from(9)),
            ("/payload/summary/status", Value::from("ok")),
        ] {
            let mut changed = evidence.clone();
            *changed
                .payload
                .pointer_mut(pointer)
                .unwrap_or_else(|| panic!("evidence field")) = value;
            assert!(
                validate_computed(&changed).is_err(),
                "evidence denominator or quality: {pointer}"
            );
        }
        for (pointer, value) in [
            ("/payload/above/0/matchId", Value::from("missing-match")),
            (
                "/payload/above/0/playedAt",
                Value::from("2026-12-31T00:00:00.000000Z"),
            ),
        ] {
            let mut changed = evidence.clone();
            *changed
                .payload
                .pointer_mut(pointer)
                .unwrap_or_else(|| panic!("evidence row")) = value;
            assert!(
                validate_computed(&changed).is_ok(),
                "reference checks belong to the artifact set"
            );
            let result = validate_with_replacement(&resources, &changed);
            assert!(
                result.is_err(),
                "evidence points to another match: {pointer}"
            );
        }
    }

    #[test]
    fn aggregate_nested_shape_type_enum_and_reference_mutations_are_rejected() {
        let resources = compute_all(&input(2));
        let kind = ComputedResourceKind::Aggregate;

        let mut unknown = overall_resource(&resources, &kind);
        unknown
            .payload
            .pointer_mut("/metricsByPlayer/0/rank")
            .and_then(Value::as_object_mut)
            .unwrap_or_else(|| panic!("rank metrics"))
            .insert(String::from("unexpected"), Value::Bool(true));
        assert!(matches!(
            validate_computed(&unknown),
            Err(PayloadError::InvalidSchema)
        ));

        let mut wrong_type = overall_resource(&resources, &kind);
        *wrong_type
            .payload
            .pointer_mut("/rankDistribution/0/cells/0/count")
            .unwrap_or_else(|| panic!("rank count")) = Value::String(String::from("1"));
        assert!(matches!(
            validate_computed(&wrong_type),
            Err(PayloadError::InvalidSchema)
        ));

        let mut wrong_enum = overall_resource(&resources, &kind);
        *wrong_enum
            .payload
            .pointer_mut("/metricsByPlayer/0/qualityStatus")
            .unwrap_or_else(|| panic!("quality status")) = Value::String(String::from("unknown"));
        assert!(matches!(
            validate_computed(&wrong_enum),
            Err(PayloadError::InvalidSchema)
        ));

        let mut wrong_reference = overall_resource(&resources, &kind);
        *wrong_reference
            .payload
            .pointer_mut("/summary/leaderMemberIds/0")
            .unwrap_or_else(|| panic!("leader member")) =
            Value::String(String::from("member-unknown"));
        assert!(matches!(
            validate_computed(&wrong_reference),
            Err(PayloadError::ReferenceMismatch)
        ));

        let mut duplicate_item = overall_resource(&resources, &kind);
        let first_item = duplicate_item
            .payload
            .pointer("/rankDistribution/0/cells/0/itemId")
            .cloned()
            .unwrap_or_else(|| panic!("first item id"));
        *duplicate_item
            .payload
            .pointer_mut("/rankDistribution/0/cells/1/itemId")
            .unwrap_or_else(|| panic!("second item id")) = first_item;
        assert!(matches!(
            validate_computed(&duplicate_item),
            Err(PayloadError::ReferenceMismatch)
        ));

        let mut wrong_match_category = overall_resource(&resources, &kind);
        *wrong_match_category
            .payload
            .pointer_mut("/matchNoInEvent/entries/0/category")
            .unwrap_or_else(|| panic!("match category")) =
            Value::String(String::from("additional"));
        assert!(matches!(
            validate_computed(&wrong_match_category),
            Err(PayloadError::InvalidSchema)
        ));

        let mut wrong_player_order = overall_resource(&resources, &kind);
        wrong_player_order
            .payload
            .pointer_mut("/matchNoInEvent/entries/0/players")
            .and_then(Value::as_array_mut)
            .unwrap_or_else(|| panic!("match players"))
            .swap(0, 1);
        assert!(matches!(
            validate_computed(&wrong_player_order),
            Err(PayloadError::ReferenceMismatch)
        ));

        let mut wrong_match_order = overall_resource(&resources, &kind);
        wrong_match_order
            .payload
            .pointer_mut("/matchNoInEvent/entries")
            .and_then(Value::as_array_mut)
            .unwrap_or_else(|| panic!("match entries"))
            .swap(0, 1);
        assert!(matches!(
            validate_computed(&wrong_match_order),
            Err(PayloadError::InvalidSchema)
        ));
    }

    #[test]
    fn every_non_aggregate_variant_rejects_a_nested_contract_mutation() {
        let resources = compute_all(&input(2));

        let mut review = overall_resource(&resources, &ComputedResourceKind::Review);
        remove_field(&mut review, "/baseline", "qualityStatus");
        assert!(matches!(
            validate_computed(&review),
            Err(PayloadError::InvalidSchema)
        ));

        let variants = [
            (
                DrilldownMetric::RankAverageHistory,
                "/payload/summary",
                "currentAverageRank",
            ),
            (
                DrilldownMetric::PlayOrderRankHistory,
                "/payload/summary",
                "countsByPlayOrder",
            ),
            (
                DrilldownMetric::ExpectedRankGapEvidence,
                "/payload/summary",
                "aboveCount",
            ),
        ];
        for (metric, pointer, field) in variants {
            let kind = ComputedResourceKind::Drilldown {
                member_id: String::from("member-1"),
                metric,
            };
            let mut resource = overall_resource(&resources, &kind);
            remove_field(&mut resource, pointer, field);
            assert!(
                matches!(
                    validate_computed(&resource),
                    Err(PayloadError::InvalidSchema)
                ),
                "mutation accepted: {metric:?}"
            );
        }

        let mut context = overall_resource(
            &resources,
            &ComputedResourceKind::MatchContext {
                match_id: String::from("match-1"),
            },
        );
        remove_field(&mut context, "/match/players/0", "revenueRank");
        assert!(matches!(
            validate_computed(&context),
            Err(PayloadError::InvalidSchema)
        ));
    }

    #[test]
    fn resource_set_rejects_dangling_focus_and_missing_drilldown() {
        let mut resources = compute_all(&input(1));
        let context = resources
            .iter_mut()
            .find(|resource| {
                resource.scope == ScopeRef::Overall
                    && resource.kind
                        == ComputedResourceKind::MatchContext {
                            match_id: String::from("match-1"),
                        }
            })
            .unwrap_or_else(|| panic!("overall context"));
        *context
            .payload
            .pointer_mut("/match/focusedItemIds/0")
            .unwrap_or_else(|| panic!("focused item")) =
            Value::String(String::from("missing:item"));
        let mut validator = PayloadSetValidator::new();
        assert!(matches!(
            resources
                .iter()
                .try_for_each(|resource| validator.add_computed(resource)),
            Err(PayloadError::ReferenceMismatch)
        ));

        let mut incomplete_resources = compute_all(&input(1));
        incomplete_resources.retain(|resource| {
            resource.scope != ScopeRef::Overall
                || resource.kind
                    != ComputedResourceKind::Drilldown {
                        member_id: String::from("member-1"),
                        metric: DrilldownMetric::ExpectedRankGapEvidence,
                    }
        });
        let mut incomplete_validator = PayloadSetValidator::new();
        for resource in &incomplete_resources {
            assert!(incomplete_validator.add_computed(resource).is_ok());
        }
        assert!(matches!(
            incomplete_validator.finish(),
            Err(PayloadError::ResourceSetMismatch)
        ));
    }
}
