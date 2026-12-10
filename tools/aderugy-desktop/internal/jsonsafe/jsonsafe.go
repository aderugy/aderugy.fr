// Package jsonsafe encodes answers that may hold NaN or ±Inf (PioSOLVER and
// PT4 both produce them: an empty range, a stat with no hands), which
// encoding/json refuses. Such a value becomes null where it can (a pointer,
// an interface, a map entry of pointer type) and 0 where it can't (a plain
// float64 field).
package jsonsafe

import (
	"encoding/json"
	"errors"
	"math"
	"reflect"
)

// Marshal is json.Marshal, retried once with every NaN / Inf replaced. A nil
// slice or map as the whole answer is sent as [] or {}, never as null.
func Marshal(v any) ([]byte, error) {
	if rv := reflect.ValueOf(v); rv.IsValid() {
		switch {
		case rv.Kind() == reflect.Slice && rv.IsNil():
			return []byte("[]"), nil
		case rv.Kind() == reflect.Map && rv.IsNil():
			return []byte("{}"), nil
		}
	}
	b, err := json.Marshal(v)
	var uv *json.UnsupportedValueError
	if err == nil || !errors.As(err, &uv) {
		return b, err
	}
	return json.Marshal(Clean(v))
}

// Clean returns v with every NaN / Inf replaced. Pointers are followed and
// cleaned in place: answers are built for one request.
func Clean(v any) any {
	if v == nil {
		return nil
	}
	root := reflect.New(reflect.TypeOf(v))
	root.Elem().Set(reflect.ValueOf(v))
	clean(root.Elem(), map[uintptr]bool{})
	return root.Elem().Interface()
}

func bad(f float64) bool { return math.IsNaN(f) || math.IsInf(f, 0) }

// clean fixes an addressable value in place.
func clean(v reflect.Value, seen map[uintptr]bool) {
	switch v.Kind() {
	case reflect.Float32, reflect.Float64:
		if bad(v.Float()) {
			v.SetFloat(0)
		}
	case reflect.Pointer:
		if v.IsNil() {
			return
		}
		if k := v.Elem().Kind(); (k == reflect.Float64 || k == reflect.Float32) && bad(v.Elem().Float()) {
			v.Set(reflect.Zero(v.Type())) // null
			return
		}
		p := v.Pointer()
		if seen[p] {
			return
		}
		seen[p] = true
		clean(v.Elem(), seen)
	case reflect.Interface:
		if v.IsNil() {
			return
		}
		inner := v.Elem()
		if (inner.Kind() == reflect.Float64 || inner.Kind() == reflect.Float32) && bad(inner.Float()) {
			v.Set(reflect.Zero(v.Type())) // null
			return
		}
		cp := reflect.New(inner.Type()).Elem()
		cp.Set(inner)
		clean(cp, seen)
		v.Set(cp)
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			if f := v.Field(i); f.CanSet() {
				clean(f, seen)
			}
		}
	case reflect.Slice:
		if v.IsNil() {
			return
		}
		fallthrough
	case reflect.Array:
		for i := 0; i < v.Len(); i++ {
			clean(v.Index(i), seen)
		}
	case reflect.Map:
		if v.IsNil() {
			return
		}
		iter := v.MapRange()
		type kv struct{ k, v reflect.Value }
		var fixes []kv
		for iter.Next() {
			cp := reflect.New(iter.Value().Type()).Elem()
			cp.Set(iter.Value())
			clean(cp, seen)
			fixes = append(fixes, kv{iter.Key(), cp})
		}
		for _, f := range fixes {
			v.SetMapIndex(f.k, f.v)
		}
	}
}
