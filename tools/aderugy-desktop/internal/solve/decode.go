package solve

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

// numericKeys: the spec's top-level number fields.
var numericKeys = map[string]bool{"pot": true, "stack": true, "accuracyPct": true, "maxMinutes": true, "rakePct": true, "rakeCap": true}

// DecodeSpec reads a spec strictly (unknown fields refused) but forgives
// numbers sent as text ("40", "5,5", "5.5%") and a tree sent as a JSON string:
// an MCP client working from an older tool schema sends fields it does not
// know about as strings.
func DecodeSpec(data []byte) (Spec, error) {
	var spec Spec
	var raw map[string]any
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	if err := d.Decode(&raw); err != nil {
		return spec, err
	}
	for k, v := range raw {
		switch {
		case numericKeys[k]:
			raw[k] = toNumber(v)
		case k == "buildOnly":
			if s, ok := v.(string); ok {
				if b, err := strconv.ParseBool(strings.TrimSpace(s)); err == nil {
					raw[k] = b
				}
			}
		case k == "tree":
			if s, ok := v.(string); ok {
				var t any
				td := json.NewDecoder(strings.NewReader(s))
				td.UseNumber()
				if err := td.Decode(&t); err == nil {
					v = t
				}
			}
			raw[k] = numbersIn(v)
		}
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return spec, err
	}
	d = json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&spec); err != nil {
		return spec, err
	}
	return spec, nil
}

// toNumber: "40", " 5,5 ", "5.5%" → a JSON number; anything else unchanged.
func toNumber(v any) any {
	s, ok := v.(string)
	if !ok {
		return v
	}
	t := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s), "%"))
	t = strings.Replace(t, ",", ".", 1)
	f, err := strconv.ParseFloat(t, 64)
	if err != nil {
		return v
	}
	return json.Number(strconv.FormatFloat(f, 'f', -1, 64))
}

// numbersIn: every numeric string in a tree (objects and arrays) → a number.
func numbersIn(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			x[k] = numbersIn(e)
		}
		return x
	case []any:
		for i, e := range x {
			x[i] = numbersIn(e)
		}
		return x
	case string:
		return toNumber(x)
	}
	return v
}
