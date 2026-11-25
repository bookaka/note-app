# Local changes to the vendored ygo

This directory is a copy of github.com/Deln0r/ygo v1.31.0 (MIT, see LICENSE) with only the
non-test Go sources of the root package and `internal/`, and these changes:

1. `internal/types/xml.go`: added `XmlElement.SetAttributeAny`, which stores a typed attribute value.
   The upstream `SetAttribute` takes a string only, but the editor keeps `checked` as a boolean and
   `level` as a number, so notes written by the server (Markdown from an agent) need typed values.
2. `internal/types/xml.go`: added `XmlElement.GetAttributeAny`, the typed counterpart for reading
   (`GetAttribute` returns a value only when it was stored as a string).

Keep this list current. When upstream offers the same, drop the copy and the `replace` in go.mod.
