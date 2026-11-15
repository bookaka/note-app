package permission

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// Every exported function or method of the packages that touch notes, folders, the change log, Yjs
// data, notices or stored answers must take a permission.Granted, FolderGranted or Scope, so the
// permission module cannot be skipped. The few that do not are listed here with the reason; a new
// one fails this test until it is either given a grant or added here on purpose.
var exemptFromGrant = map[string]string{
	// Constructors and wiring.
	"notes.New": "constructor", "bodysync.New": "constructor", "bodysync.NewCompactor": "constructor",
	"lifecycle.New": "constructor", "notices.New": "constructor", "folders.New": "constructor",
	"bodysync.Service.OnAppend": "wiring", "bodysync.Service.OnCompactionDue": "wiring",
	"bodysync.Service.Engine": "wiring", "lifecycle.Service.SetNotifier": "wiring",
	// Pure helpers that read no stored data.
	"notes.Message": "error text", "notes.RequestHash": "hash of a request", "folders.Message": "error text",
	"idempotency.Hash":         "hash of a request",
	"notes.ScanNote":           "scans a row the caller already read under a grant",
	"notes.Change.MarshalJSON": "encodes a feed row already read under a scope",
	"bodysync.CleanRef":        "input check", "bodysync.Service.Check": "decode check of untrusted bytes",
	"bodysync.State.Parts": "method of a value already read", "bodysync.Service.SyncFrom": "works on a state already read",
	"bodysync.Service.Committed":    "runs listeners for an append made under a grant",
	"lifecycle.Service.DatabaseNow": "reads the clock",
	// Idempotency rows are keyed by the caller's user id inside the caller's transaction.
	"notes.ClaimKey": "idempotency, inside a granted transaction", "notes.StoreReply": "idempotency, inside a granted transaction",
	"idempotency.Claim": "idempotency, inside a granted transaction", "idempotency.Store": "idempotency, inside a granted transaction",
	// Background jobs: no user acts; each note is locked through Authorizer.Maintain.
	"notes.Service.DeleteOldIdempotencyKeys": "maintenance by age, no note data returned",
	"bodysync.Compactor.Enqueue":             "queues an id", "bodysync.Compactor.Run": "job loop",
	"bodysync.Compactor.ScanOnStartup": "queues ids", "bodysync.Compactor.CompactNote": "job; locks with Maintain",
	"lifecycle.Service.PurgeDue": "job; locks with Maintain",
	"folders.PurgeDue":           "job; locks with MaintainFolder (and Maintain for moved notes)",
	"folders.Service.SetAudit":   "wiring",
}

func TestServiceFunctionsTakeAGrantOrAScope(t *testing.T) {
	var found []string
	for _, pkg := range []string{"notes", "bodysync", "lifecycle", "notices", "folders", "idempotency"} {
		fset := token.NewFileSet()
		files, err := filepath.Glob(filepath.Join("..", pkg, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(fset, file, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, decl := range f.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok || !fn.Name.IsExported() {
					continue
				}
				name := pkg + "." + fn.Name.Name
				if fn.Recv != nil && len(fn.Recv.List) == 1 {
					recv := fn.Recv.List[0].Type
					if star, ok := recv.(*ast.StarExpr); ok {
						recv = star.X
					}
					ident, ok := recv.(*ast.Ident)
					if !ok || !ident.IsExported() {
						continue
					}
					name = pkg + "." + ident.Name + "." + fn.Name.Name
				}
				found = append(found, name)
				if takesGrant(fn) {
					continue
				}
				if _, ok := exemptFromGrant[name]; !ok {
					t.Errorf("%s takes neither a permission.Granted nor a permission.Scope (give it one, or list it in exemptFromGrant with the reason)", name)
				}
			}
		}
	}
	// The list must not hold stale names.
	sort.Strings(found)
	have := map[string]bool{}
	for _, n := range found {
		have[n] = true
	}
	for n := range exemptFromGrant {
		if !have[n] {
			t.Errorf("exemptFromGrant names %s, which no longer exists", n)
		}
	}
	if len(found) < 20 {
		t.Fatalf("only %d exported functions found; is the parsing still right?", len(found))
	}
}

func takesGrant(fn *ast.FuncDecl) bool {
	for _, field := range fn.Type.Params.List {
		sel, ok := field.Type.(*ast.SelectorExpr)
		if !ok {
			continue
		}
		pkg, ok := sel.X.(*ast.Ident)
		if ok && pkg.Name == "permission" && (sel.Sel.Name == "Granted" || sel.Sel.Name == "FolderGranted" || sel.Sel.Name == "Scope") {
			return true
		}
	}
	return false
}
