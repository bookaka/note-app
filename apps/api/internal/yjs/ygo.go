package yjs

import (
	"fmt"
	"strings"

	ygo "github.com/Deln0r/ygo"
)

// New returns the Engine backed by github.com/Deln0r/ygo (pinned in go.mod).
func New() Engine { return ygoEngine{} }

type ygoEngine struct{}

// safely runs fn and turns a panic inside the library into ErrInvalidUpdate. The panic value is
// not echoed: it could contain bytes of the update.
func safely(fn func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%w (library failure)", ErrInvalidUpdate)
		}
	}()
	return fn()
}

func checkUpdate(b []byte) error {
	if len(b) > MaxUpdateBytes {
		return ErrTooLarge
	}
	return nil
}

func checkState(b []byte) error {
	if len(b) > MaxStateBytes {
		return ErrTooLarge
	}
	return nil
}

func invalid(err error) error { return fmt.Errorf("%w: %s", ErrInvalidUpdate, errorClass(err)) }

// errorClass keeps update bytes out of error text.
func errorClass(err error) string { return fmt.Sprintf("%T", err) }

func (ygoEngine) Validate(update []byte) error {
	if err := checkUpdate(update); err != nil {
		return err
	}
	return safely(func() error {
		if err := ygo.ValidateUpdate(update); err != nil {
			return invalid(err)
		}
		return nil
	})
}

func (ygoEngine) Merge(updates [][]byte) ([]byte, error) {
	if len(updates) == 0 {
		return nil, ErrNoUpdates
	}
	for _, u := range updates {
		if err := checkState(u); err != nil {
			return nil, err
		}
	}
	var merged []byte
	err := safely(func() error {
		m, err := ygo.MergeUpdates(updates)
		if err != nil {
			return invalid(err)
		}
		merged = m
		return nil
	})
	if err == nil {
		err = checkState(merged)
	}
	return merged, err
}

func (ygoEngine) Diff(state []byte, stateVector []byte) ([]byte, error) {
	if err := checkState(state); err != nil {
		return nil, err
	}
	if len(stateVector) == 0 {
		return append([]byte(nil), state...), nil
	}
	var diff []byte
	err := safely(func() error {
		d, err := ygo.DiffUpdate(state, stateVector)
		if err != nil {
			return invalid(err)
		}
		diff = d
		return nil
	})
	return diff, err
}

func (ygoEngine) StateVector(update []byte) ([]byte, error) {
	if err := checkState(update); err != nil {
		return nil, err
	}
	var sv []byte
	err := safely(func() error {
		v, err := ygo.EncodeStateVectorFromUpdate(update)
		if err != nil {
			return invalid(err)
		}
		sv = v
		return nil
	})
	return sv, err
}

func (ygoEngine) PlainText(state []byte, fragment string) (string, error) {
	if err := checkState(state); err != nil {
		return "", err
	}
	var out string
	err := safely(func() error {
		doc := ygo.NewDoc()
		if err := ygo.ApplyUpdate(doc, state); err != nil {
			return invalid(err)
		}
		txn := doc.WriteTxn()
		defer txn.Commit()
		frag := ygo.XmlFragmentIn(txn, fragment)
		var lines []string
		var walk func(each func(fn func(idx uint64, child any) bool))
		walk = func(each func(fn func(idx uint64, child any) bool)) {
			each(func(_ uint64, child any) bool {
				switch node := child.(type) {
				case *ygo.XmlElement:
					walk(node.Range)
				case *ygo.XmlText:
					var b strings.Builder
					for _, op := range node.ToDelta() {
						b.WriteString(op.Insert)
					}
					lines = append(lines, b.String())
				}
				return true
			})
		}
		walk(frag.Range)
		out = strings.Join(lines, "\n")
		return nil
	})
	return out, err
}
