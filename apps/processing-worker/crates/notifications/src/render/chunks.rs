use std::borrow::Cow;

use super::RenderError;

const CHUNK_UNITS: usize = 1_900;

pub(super) const fn escapes(c: char) -> bool {
    matches!(
        c,
        '\\' | '`' | '*' | '_' | '~' | '|' | '<' | '>' | '[' | ']' | '(' | ')' | '#'
    )
}

struct Span<'a> {
    text: Cow<'a, str>,
    escape: bool,
}

/// Unexpanded input spans. Each stored part boundary points into these spans, so retrying a late
/// part does not rescan earlier parts or allocate an escaped multi-megabyte note.
#[derive(Default)]
pub(super) struct Text<'a>(Vec<Span<'a>>);

impl<'a> Text<'a> {
    pub(super) fn plain(&mut self, value: impl Into<Cow<'a, str>>) {
        let text = value.into();
        if !text.is_empty() {
            self.0.push(Span {
                text,
                escape: false,
            });
        }
    }

    pub(super) fn escaped(&mut self, value: &'a str) {
        if !value.is_empty() {
            self.0.push(Span {
                text: Cow::Borrowed(value),
                escape: true,
            });
        }
    }

    pub(super) fn finish(self, limit: usize) -> Result<Chunks<'a>, RenderError> {
        let mut starts = vec![Cursor::default()];
        let mut cursor = Cursor::default();
        let mut units = 0;
        let mut newline = None;
        let mut odd_slashes = false;
        let mut before_last = cursor;
        loop {
            let before = cursor;
            let Some(c) = cursor.next(&self.0) else { break };
            if units + c.len_utf16() > CHUNK_UNITS {
                // A newline wins. Otherwise retain complete Unicode scalars and escape pairs.
                cursor = newline.unwrap_or(if odd_slashes { before_last } else { before });
                if starts.len() >= limit {
                    return Err(RenderError::TooLarge);
                }
                starts.push(cursor);
                units = 0;
                newline = None;
                odd_slashes = false;
                continue;
            }
            units += c.len_utf16();
            if c == '\n' {
                newline = Some(cursor);
            }
            odd_slashes = c == '\\' && !odd_slashes;
            before_last = before;
        }
        if units == 0 {
            return Err(RenderError::InvalidPayload);
        }
        starts.push(cursor);
        Ok(Chunks {
            spans: self.0,
            boundaries: starts,
        })
    }
}

#[derive(Clone, Copy, Default, Eq, PartialEq)]
struct Cursor {
    span: usize,
    byte: usize,
    after_escape: bool,
}

impl Cursor {
    fn next(&mut self, spans: &[Span<'_>]) -> Option<char> {
        let span = spans.get(self.span)?;
        let c = span.text.get(self.byte..)?.chars().next()?;
        if span.escape && !self.after_escape && escapes(c) {
            self.after_escape = true;
            return Some('\\');
        }
        self.after_escape = false;
        self.byte += c.len_utf8();
        if self.byte == span.text.len() {
            self.span += 1;
            self.byte = 0;
        }
        Some(c)
    }
}

pub(super) struct Chunks<'a> {
    spans: Vec<Span<'a>>,
    boundaries: Vec<Cursor>,
}

impl Chunks<'_> {
    pub(super) fn into_owned(self) -> Chunks<'static> {
        let spans = self
            .spans
            .into_iter()
            .map(|span| Span {
                text: Cow::Owned(span.text.into_owned()),
                escape: span.escape,
            })
            .collect();
        Chunks {
            spans,
            boundaries: self.boundaries,
        }
    }

    pub(super) const fn len(&self) -> usize {
        self.boundaries.len() - 1
    }

    pub(super) fn content(&self, no: usize) -> Option<String> {
        let mut start = *self.boundaries.get(no)?;
        let end = *self.boundaries.get(no.checked_add(1)?)?;
        let continuation = if no == 0 { "" } else { "（続き）" };
        let mut content = format!("分析完了 {}/{}{continuation}\n", no + 1, self.len());
        while start != end {
            content.push(start.next(&self.spans)?);
        }
        Some(content)
    }
}
