use crate::{check, ffi, found, len, Database, Error, Result};
use std::collections::BTreeMap;

mod query;
pub use query::{Group, Op, Query, Rows, Total};

/// Owned field value. Text is UTF-8. Bytes preserve arbitrary data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    Null,
    Bool(bool),
    I32(i32),
    I64(i64),
    Text(String),
    Bytes(Vec<u8>),
}
macro_rules! convert {
    ($t:ty,$v:ident) => {
        impl From<$t> for Value {
            fn from(x: $t) -> Self {
                Self::$v(x)
            }
        }
    };
}
convert!(bool, Bool);
convert!(i32, I32);
convert!(i64, I64);
convert!(String, Text);
convert!(Vec<u8>, Bytes);
impl From<&str> for Value {
    fn from(s: &str) -> Self {
        Self::Text(s.to_owned())
    }
}
impl From<&[u8]> for Value {
    fn from(b: &[u8]) -> Self {
        Self::Bytes(b.to_vec())
    }
}
impl<const N: usize> From<&[u8; N]> for Value {
    fn from(b: &[u8; N]) -> Self {
        Self::Bytes(b.to_vec())
    }
}
impl<T: Into<Value>> From<Option<T>> for Value {
    fn from(x: Option<T>) -> Self {
        x.map(Into::into).unwrap_or(Self::Null)
    }
}

/// Build a list of named values for insert or partial update.
#[macro_export]
macro_rules! fields {
    ($($name:expr => $value:expr),* $(,)?) => {
        [$(($name, $crate::Value::from($value))),*]
    };
}

/// An owned snapshot, usable after changes or after closing the database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub id: i64,
    pub fields: BTreeMap<String, Value>,
}
impl Row {
    /// Distinguish a missing field (error) from a null value.
    pub fn get(&self, field: &str) -> Result<&Value> {
        self.fields
            .get(field)
            .ok_or_else(|| Error::UnknownField(field.into()))
    }
    pub fn i32(&self, field: &str) -> Result<Option<i32>> {
        match self.get(field)? {
            Value::I32(v) => Ok(Some(*v)),
            Value::Null => Ok(None),
            _ => Err(Error::WrongType(field.into())),
        }
    }
    pub fn i64(&self, field: &str) -> Result<Option<i64>> {
        match self.get(field)? {
            Value::I64(v) => Ok(Some(*v)),
            Value::Null => Ok(None),
            _ => Err(Error::WrongType(field.into())),
        }
    }
    pub fn bool(&self, field: &str) -> Result<Option<bool>> {
        match self.get(field)? {
            Value::Bool(v) => Ok(Some(*v)),
            Value::Null => Ok(None),
            _ => Err(Error::WrongType(field.into())),
        }
    }
    pub fn text(&self, field: &str) -> Result<Option<&str>> {
        match self.get(field)? {
            Value::Text(s) => Ok(Some(s)),
            Value::Null => Ok(None),
            _ => Err(Error::WrongType(field.into())),
        }
    }
    pub fn bytes(&self, field: &str) -> Result<Option<&[u8]>> {
        match self.get(field)? {
            Value::Bytes(b) => Ok(Some(b)),
            Value::Null => Ok(None),
            _ => Err(Error::WrongType(field.into())),
        }
    }
}

/// A table definition stays open until the table and all its queries drop.
pub struct Table<'db> {
    db: &'db Database,
    raw: *mut ffi::Table,
    columns: Vec<(String, Kind)>,
}
#[derive(Clone, Copy)]
enum Kind {
    Bool,
    I32,
    I64,
    Text,
    Bytes,
}

// The native parser validates the complete definition. We need the ordered
// field names and getter types only. Doubled quotes in defaults toggle twice.
fn columns(schema: &str) -> Result<Vec<(String, Kind)>> {
    let mut quoted = false;
    let mut start = 0;
    let mut columns = Vec::new();
    for (i, c) in schema
        .char_indices()
        .chain(std::iter::once((schema.len(), ';')))
    {
        if c == '\'' {
            quoted = !quoted;
        }
        if quoted || !matches!(c, ',' | ';') {
            continue;
        }
        let mut words = schema[start..i]
            .split(|c: char| c == '=' || ('\t'..='\r').contains(&c) || c == ' ')
            .filter(|w| !w.is_empty());
        let name = words.next().ok_or(Error::BadArgument)?;
        let kind = match words.next() {
            Some("bool") => Kind::Bool,
            Some("i32") => Kind::I32,
            Some("i64") => Kind::I64,
            Some("text") => Kind::Text,
            Some("bytes") => Kind::Bytes,
            _ => return Err(Error::BadArgument),
        };
        columns.push((name.to_owned(), kind));
        if c == ';' {
            break;
        }
        start = i + 1;
    }
    Ok(columns)
}

impl Database {
    pub fn table(&self, name: &str, schema: &str) -> Result<Table<'_>> {
        // SAFETY: both slices live through open, which copies their bytes.
        // Every returned handle, including on schema failure, needs close.
        let raw = unsafe {
            ffi::emperor_table_open(
                self.raw,
                name.as_ptr(),
                len(name.as_bytes())?,
                schema.as_ptr(),
                len(schema.as_bytes())?,
            )
        };
        let mut table = Table {
            db: self,
            raw,
            columns: Vec::new(),
        };
        let status = unsafe { ffi::emperor_table_status(raw) };
        if status != 0 {
            let at = unsafe { ffi::emperor_table_mistake(raw) };
            if at >= 0 {
                return Err(Error::InvalidSchema(at as usize));
            }
            check(status)?;
        }
        table.columns = columns(schema)?;
        Ok(table)
    }
}
impl Drop for Table<'_> {
    fn drop(&mut self) {
        // SAFETY: the unique table handle outlives all its native rows and queries.
        unsafe { ffi::emperor_table_close(self.raw) }
    }
}

impl Table<'_> {
    fn field(&self, name: &str) -> Result<u32> {
        self.columns
            .iter()
            .position(|(key, _)| key == name)
            .map(|i| i as u32)
            .ok_or_else(|| Error::UnknownField(name.into()))
    }
    pub fn len(&self) -> Result<u64> {
        self.db.status()?;
        Ok(unsafe { ffi::emperor_table_rows(self.raw) })
    }
    pub fn is_empty(&self) -> Result<bool> {
        Ok(self.len()? == 0)
    }

    /// Build at most this many rows of pending indexes. True when complete.
    pub fn tidy(&self, most: u32) -> Result<bool> {
        if most == 0 {
            return Err(Error::BadArgument);
        }
        match unsafe { ffi::emperor_table_tidy(self.raw, most) } {
            11 => Ok(false),
            code => {
                check(code)?;
                Ok(true)
            }
        }
    }
    pub fn insert<'a>(&self, fields: impl IntoIterator<Item = (&'a str, Value)>) -> Result<i64> {
        let row = Buffer::new(self);
        for (name, value) in fields {
            row.set(name, value)?;
        }
        check(unsafe { ffi::emperor_insert(row.raw) })?;
        Ok(unsafe { ffi::emperor_row_id(row.raw) })
    }
    /// Change only the named fields. The id cannot be replaced.
    pub fn update<'a>(
        &self,
        id: i64,
        fields: impl IntoIterator<Item = (&'a str, Value)>,
    ) -> Result<()> {
        let row = Buffer::new(self);
        check(unsafe { ffi::emperor_set_i64(row.raw, 0, id) })?;
        for (name, value) in fields {
            if self.field(name)? == 0 {
                return Err(Error::BadArgument);
            }
            row.set(name, value)?;
        }
        check(unsafe { ffi::emperor_update(row.raw) })
    }
    pub fn get(&self, id: i64) -> Result<Option<Row>> {
        let row = Buffer::new(self);
        if !found(unsafe { ffi::emperor_read(row.raw, id) })? {
            return Ok(None);
        }
        row.snapshot().map(Some)
    }
    pub fn delete(&self, id: i64) -> Result<bool> {
        found(unsafe { ffi::emperor_delete_row(self.raw, id) })
    }
}

// SAFETY: all native row operations use a buffer owned here, borrowed
// from one live table. No pointer or slice into the engine escapes.
struct Buffer<'t> {
    table: &'t Table<'t>,
    raw: *mut ffi::Row,
}
impl<'t> Buffer<'t> {
    fn new(table: &'t Table<'t>) -> Self {
        Self {
            table,
            raw: unsafe { ffi::emperor_row_new(table.raw) },
        }
    }
    fn set(&self, name: &str, value: Value) -> Result<()> {
        let f = self.table.field(name)?;
        let r = self.raw;
        // The text setter copies the bytes before returning.
        let bytes = |b: &[u8]| check(unsafe { ffi::emperor_set_text(r, f, b.as_ptr(), len(b)?) });
        unsafe {
            check(match value {
                Value::Null => ffi::emperor_set_null(r, f),
                Value::Bool(v) => ffi::emperor_set_bool(r, f, v),
                Value::I32(v) => ffi::emperor_set_i32(r, f, v),
                Value::I64(v) => ffi::emperor_set_i64(r, f, v),
                Value::Text(v) => return bytes(v.as_bytes()),
                Value::Bytes(v) => {
                    if matches!(self.table.columns[f as usize].1, Kind::Text) {
                        std::str::from_utf8(&v).map_err(|_| Error::InvalidUtf8)?;
                    }
                    return bytes(&v);
                }
            })
        }
    }
    fn value(&self, f: u32) -> Result<Value> {
        let r = self.raw;
        unsafe {
            if ffi::emperor_is_null(r, f) {
                return Ok(Value::Null);
            }
            Ok(match self.table.columns[f as usize].1 {
                Kind::Bool => Value::Bool(ffi::emperor_get_bool(r, f)),
                Kind::I32 => Value::I32(ffi::emperor_get_i32(r, f)),
                Kind::I64 => Value::I64(ffi::emperor_get_i64(r, f)),
                kind => {
                    let bytes = self
                        .table
                        .db
                        .bytes(|ptr, n| ffi::emperor_get_text(r, f, ptr, n))?
                        .ok_or(Error::BadArgument)?;
                    if matches!(kind, Kind::Text) {
                        Value::Text(String::from_utf8(bytes).map_err(|_| Error::InvalidUtf8)?)
                    } else {
                        Value::Bytes(bytes)
                    }
                }
            })
        }
    }
    fn snapshot(&self) -> Result<Row> {
        let mut fields = BTreeMap::new();
        for (i, (name, _)) in self.table.columns.iter().enumerate() {
            fields.insert(name.clone(), self.value(i as u32)?);
        }
        Ok(Row {
            id: unsafe { ffi::emperor_row_id(self.raw) },
            fields,
        })
    }
}
impl Drop for Buffer<'_> {
    fn drop(&mut self) {
        unsafe { ffi::emperor_row_free(self.raw) }
    }
}
