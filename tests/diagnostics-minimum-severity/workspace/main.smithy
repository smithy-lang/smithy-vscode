$version: "2.0"

// Emits a validation event of each severity.
metadata validators = [
    {
        name: "EmitEachSelector"
        id: "NoteEvent"
        severity: "NOTE"
        configuration: { selector: "[id = example.weather#NoteShape]" }
    }
    {
        name: "EmitEachSelector"
        id: "WarningEvent"
        severity: "WARNING"
        configuration: { selector: "[id = example.weather#WarningShape]" }
    }
    {
        name: "EmitEachSelector"
        id: "DangerEvent"
        severity: "DANGER"
        configuration: { selector: "[id = example.weather#DangerShape]" }
    }
]

namespace example.weather

string NoteShape

string WarningShape

string DangerShape

// User-defined validators can't emit errors, so this uses an invalid range instead.
@range(min: 5, max: 1)
integer ErrorShape
