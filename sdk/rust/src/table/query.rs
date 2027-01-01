use super::{Buffer, Row, Table, Value};
use crate::{check, ffi, found, len, Error, Result};
use std::collections::BTreeMap;

/// Comparison performed inside the engine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Op {
    Eq = 1,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Contains,
    StartsWith,
}

/// A single-use query. Predicates, ordering, pagination and totals run in
/// the native library. Consume it with `first`, `rows`, `count` or `group_by`.
pub struct Query<'t> {
    table: &'t Table<'t>,
    raw: *mut ffi::Query,
    next_filter: u32,
}
impl Table<'_> {
    /// Select a named index (e.g. `"views desc"`) or `""` for primary-key order.
    /// The engine may report an invalid index on the first query operation.
    pub fn query(&self, index: &str) -> Result<Query<'_>> {
        let raw =
            unsafe { ffi::emperor_query_new(self.raw, index.as_ptr(), len(index.as_bytes())?) };
        Ok(Query {
            table: self,
            raw,
            next_filter: 0,
        })
    }
}
impl Drop for Query<'_> {
    fn drop(&mut self) {
        unsafe { ffi::emperor_query_free(self.raw) }
    }
}

// SAFETY: the query owns a fresh native cursor and borrows its table.
// Each operation consumes the builder. Buffers for next() always come
// from that exact table, and the engine copies all input bytes.
impl<'t> Query<'t> {
    /// Match the next field of a compound index.
    pub fn eq(self, value: impl Into<Value>) -> Result<Self> {
        let q = self.raw;
        let bytes = |v: &[u8]| check(unsafe { ffi::emperor_where_text(q, v.as_ptr(), len(v)?) });
        match value.into() {
            Value::Null => check(unsafe { ffi::emperor_where_null(q) }),
            Value::Bool(v) => check(unsafe { ffi::emperor_where_bool(q, v) }),
            Value::I32(v) => check(unsafe { ffi::emperor_where_i32(q, v) }),
            Value::I64(v) => check(unsafe { ffi::emperor_where_i64(q, v) }),
            Value::Text(v) => bytes(v.as_bytes()),
            Value::Bytes(v) => bytes(&v),
        }?;
        Ok(self)
    }
    /// Inclusive start in index order. Specify `until` first for a bounded range.
    pub fn from(self, value: impl Into<Value>) -> Result<Self> {
        let q = self.eq(value)?;
        check(unsafe { ffi::emperor_where_from(q.raw) })?;
        Ok(q)
    }
    /// Inclusive end in index order.
    pub fn until(self, value: impl Into<Value>) -> Result<Self> {
        let q = self.eq(value)?;
        check(unsafe { ffi::emperor_where_until(q.raw) })?;
        Ok(q)
    }
    /// Begin another index range. Overlapping ranges may return duplicates.
    pub fn or_range(self) -> Result<Self> {
        check(unsafe { ffi::emperor_where_or(self.raw) })?;
        Ok(self)
    }

    /// Require a predicate in addition to the index bounds.
    pub fn filter(self, field: &str, op: Op, value: impl Into<Value>) -> Result<Self> {
        self.any([(field, op, value.into())])
    }
    /// Require at least one match in this group. Groups are combined with AND.
    pub fn any<'a>(
        mut self,
        tests: impl IntoIterator<Item = (&'a str, Op, Value)>,
    ) -> Result<Self> {
        let q = self.raw;
        let group = self.next_filter;
        let mut empty = true;
        for (name, op, value) in tests {
            empty = false;
            let f = self.table.field(name)?;
            let code = op as u32;
            let bytes = |v: &[u8]| {
                check(unsafe { ffi::emperor_match_text(q, group, f, code, v.as_ptr(), len(v)?) })
            };
            match value {
                Value::Null if matches!(op, Op::Eq | Op::Ne) => {
                    check(unsafe { ffi::emperor_match_null(q, group, f, op == Op::Eq) })
                }
                Value::Null => Err(Error::BadArgument),
                Value::Bool(v) => check(unsafe { ffi::emperor_match_bool(q, group, f, code, v) }),
                Value::I32(v) => check(unsafe { ffi::emperor_match_i32(q, group, f, code, v) }),
                Value::I64(v) => check(unsafe { ffi::emperor_match_i64(q, group, f, code, v) }),
                Value::Text(v) => bytes(v.as_bytes()),
                Value::Bytes(v) => bytes(&v),
            }?;
        }
        if empty {
            return Err(Error::BadArgument);
        }
        self.next_filter = group.checked_add(1).ok_or(Error::TooLarge)?;
        Ok(self)
    }
    pub fn order_by(self, fields: &str) -> Result<Self> {
        check(unsafe {
            ffi::emperor_query_order(self.raw, fields.as_ptr(), len(fields.as_bytes())?)
        })?;
        Ok(self)
    }
    /// Skip the first `offset` results, then return at most `limit`.
    pub fn page(self, offset: u64, limit: u64) -> Result<Self> {
        let n = |v| i64::try_from(v).map_err(|_| Error::TooLarge);
        check(unsafe { ffi::emperor_query_limit(self.raw, n(offset)?, n(limit)?) })?;
        Ok(self)
    }
    pub fn rows(self) -> Rows<'t> {
        let buffer = Buffer::new(self.table);
        Rows {
            query: self,
            buffer,
            done: false,
        }
    }
    pub fn first(self) -> Result<Option<Row>> {
        self.rows().next().transpose()
    }
    /// Count all matching rows, ignoring pagination.
    pub fn count(self) -> Result<u64> {
        let n = unsafe { ffi::emperor_query_count(self.raw) };
        u64::try_from(n).map_err(|_| self.table.db.failed())
    }
    /// Aggregate numeric fields, returning one entry per distinct key.
    /// Pass no keys to aggregate over the entire result.
    pub fn group_by(self, keys: &[&str], totals: &[&str]) -> Result<Vec<Group>> {
        let fields = keys
            .iter()
            .map(|k| self.table.field(k))
            .collect::<Result<Vec<_>>>()?;
        let names = keys.join(", ");
        let q = self.raw;
        check(unsafe { ffi::emperor_group_by(q, names.as_ptr(), len(names.as_bytes())?, 1) })?;
        let mut ids = Vec::new();
        for name in totals {
            let field = self.table.field(name)?;
            let id = unsafe { ffi::emperor_group_total(q, field) };
            ids.push(u32::try_from(id).map_err(|_| Error::WrongType((*name).into()))?);
        }
        let row = Buffer::new(self.table);
        let mut groups = Vec::new();
        while found(unsafe { ffi::emperor_query_next(q, row.raw) })? {
            let mut key = BTreeMap::new();
            for (&name, &field) in keys.iter().zip(&fields) {
                key.insert(name.to_owned(), row.value(field)?);
            }
            let mut values = BTreeMap::new();
            for (&name, &id) in totals.iter().zip(&ids) {
                let get = |kind| unsafe { ffi::emperor_group_value(q, id, kind) };
                values.insert(
                    name.to_owned(),
                    Total {
                        sum: get(0),
                        min: get(1),
                        max: get(2),
                        non_null: get(3),
                    },
                );
            }
            groups.push(Group {
                key,
                rows: unsafe { ffi::emperor_group_rows(q) },
                totals: values,
            });
        }
        Ok(groups)
    }
}

/// A group and its aggregate values, keyed by field name.
#[derive(Debug, Clone)]
pub struct Group {
    pub key: BTreeMap<String, Value>,
    pub rows: i64,
    pub totals: BTreeMap<String, Total>,
}
/// Native aggregate values. Min and max are zero for an all-null field.
#[derive(Debug, Clone, Copy)]
pub struct Total {
    pub sum: i64,
    pub min: i64,
    pub max: i64,
    pub non_null: i64,
}

/// A streaming cursor. Each result owns its data.
pub struct Rows<'t> {
    query: Query<'t>,
    buffer: Buffer<'t>,
    done: bool,
}
impl Iterator for Rows<'_> {
    type Item = Result<Row>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        self.done = true;
        let result =
            match found(unsafe { ffi::emperor_query_next(self.query.raw, self.buffer.raw) }) {
                Ok(false) => return None,
                Err(e) => Err(e),
                Ok(true) => self.buffer.snapshot(),
            };
        self.done = result.is_err();
        Some(result)
    }
}
impl std::iter::FusedIterator for Rows<'_> {}
