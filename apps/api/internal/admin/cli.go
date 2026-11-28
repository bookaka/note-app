package admin

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"github.com/SherClockHolmes/webpush-go"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/term"

	"note/api/internal/auth"
	"note/api/internal/db"
	"note/api/internal/diagnostics"
	"note/api/internal/teams"
)

const usage = "usage: api admin <bootstrap|reset-password|account-limit|remove-user|replay-audit|migrate|vapid|diagnostics|storage-check> ..."

// BootstrapArgs are the parsed flags of "api admin bootstrap".
type BootstrapArgs struct{ Email string }

func newFlags(name string) (*flag.FlagSet, *strings.Builder) {
	var sink strings.Builder
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(&sink)
	return fs, &sink
}

// ParseBootstrapArgs reads --email (required). There is no password flag, and no username: an
// account is named by its email only.
func ParseBootstrapArgs(args []string) (BootstrapArgs, error) {
	fs, _ := newFlags("bootstrap")
	var a BootstrapArgs
	fs.StringVar(&a.Email, "email", "", "email address of the first account")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		return a, errors.New("usage: api admin bootstrap --email <address>  (the password is read from the terminal or stdin)")
	}
	if a.Email == "" {
		return a, errors.New("--email is required")
	}
	return a, nil
}

// ParseResetArgs reads --email (required). There is no password flag.
func ParseResetArgs(args []string) (string, error) {
	fs, _ := newFlags("reset-password")
	var email string
	fs.StringVar(&email, "email", "", "email address of the account")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		return "", errors.New("usage: api admin reset-password --email <address>  (the new password is read from the terminal or stdin)")
	}
	if email == "" {
		return "", errors.New("--email is required")
	}
	return email, nil
}

// ReadPassword reads one password. From a terminal it prompts twice without echo; from a pipe it
// reads one line (spaces are kept, the line break is removed).
func ReadPassword(in io.Reader, prompts io.Writer) (string, error) {
	if f, ok := in.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprint(prompts, "Password: ")
		first, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(prompts)
		if err != nil {
			return "", errors.New("could not read the password")
		}
		fmt.Fprint(prompts, "Repeat: ")
		second, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(prompts)
		if err != nil || string(first) != string(second) {
			return "", errors.New("the two passwords do not match")
		}
		if len(first) == 0 {
			return "", errors.New("the password is empty")
		}
		return string(first), nil
	}
	// At most 1 KiB is read: a longer line is refused instead of being held in memory.
	limited := &io.LimitedReader{R: in, N: 1025}
	line, err := bufio.NewReader(limited).ReadString('\n')
	if limited.N <= 0 {
		return "", errors.New("the password line is too long")
	}
	if err != nil && !(errors.Is(err, io.EOF) && line != "") {
		return "", errors.New("no password was given on standard input")
	}
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return "", errors.New("the password is empty")
	}
	return line, nil
}

// Run executes "bootstrap" or "reset-password" and returns the process exit code. Error messages
// never contain the password.
func Run(ctx context.Context, e *Env, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fail := func(err error) int {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	if len(args) == 0 {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	switch args[0] {
	case "diagnostics":
		// The error reports people chose to send from Settings, newest first.
		limit, err := ParseDiagnosticsArgs(args[1:])
		if err != nil {
			return fail(err)
		}
		list, err := diagnostics.New(e.Pool).Recent(ctx, limit)
		if err != nil {
			return fail(errors.New("cannot read the reports (is the database migrated?)"))
		}
		if len(list) == 0 {
			fmt.Fprintln(stdout, "no reports")
		}
		for _, r := range list {
			fmt.Fprintf(stdout, "--- #%d %s %s %s (%s)\n%s\n", r.ID, r.CreatedAt.UTC().Format(time.RFC3339), r.Email, r.App, r.Platform, r.Text)
		}
		return 0
	case "vapid":
		// A new key pair for Web Push (the person who runs the server keeps the private one secret).
		private, public, err := webpush.GenerateVAPIDKeys()
		if err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "VAPID_PUBLIC_KEY=%s\nVAPID_PRIVATE_KEY=%s\nVAPID_SUBJECT=mailto:you@example.com\n", public, private)
		return 0
	case "bootstrap":
		a, err := ParseBootstrapArgs(args[1:])
		if err != nil {
			return fail(err)
		}
		password, err := ReadPassword(stdin, stderr)
		if err != nil {
			return fail(err)
		}
		id, err := Bootstrap(ctx, e, a.Email, password)
		if errors.Is(err, ErrAlreadyBootstrapped) {
			return fail(errors.New("an account already exists; use reset-password to change its password"))
		}
		if err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, "created the first account:", id)
		return 0
	case "reset-password":
		email, err := ParseResetArgs(args[1:])
		if err != nil {
			return fail(err)
		}
		password, err := ReadPassword(stdin, stderr)
		if err != nil {
			return fail(err)
		}
		if err := ResetPassword(ctx, e, email, password); err != nil {
			if errors.Is(err, auth.ErrUserNotFound) {
				return fail(errors.New("no active account has that email address"))
			}
			return fail(err)
		}
		fmt.Fprintln(stdout, "the password was changed and every session of that account ended")
		return 0
	case "account-limit":
		set, err := ParseAccountLimitArgs(args[1:])
		if err != nil {
			return fail(err)
		}
		if set > 0 {
			if err := e.Teams.SetAccountLimit(ctx, set); err != nil {
				return fail(errors.New(teams.Message(err)))
			}
		}
		u, err := e.Teams.Accounts(ctx)
		if err != nil {
			return fail(errors.New("cannot read the account limit (is the database migrated?)"))
		}
		fmt.Fprintf(stdout, "accounts in use: %d, limit: %d\n", u.Used, u.Limit)
		if u.Used > u.Limit {
			fmt.Fprintln(stdout, "the limit is below the number of accounts: existing accounts keep working, no new account can join")
		}
		return 0
	case "remove-user":
		email, err := parseEmailArg("remove-user", args[1:])
		if err != nil {
			return fail(err)
		}
		user, err := auth.NewPGAccounts(e.Pool).FindByEmail(ctx, email)
		if err != nil {
			return fail(errors.New("no active account has that email address"))
		}
		rep, err := e.Teams.RemoveAccount(ctx, user.ID)
		if errors.Is(err, teams.ErrUserNotFound) {
			return fail(errors.New("no active account has that email address"))
		}
		if err != nil {
			return fail(errors.New("the account could not be removed; nothing was changed"))
		}
		fmt.Fprintf(stdout, "removed account %s: every session ended, left %d team(s), deleted %d team(s) it was alone in\n",
			user.ID, len(rep.TeamsLeft), len(rep.TeamsDeleted))
		for team, owner := range rep.Promoted {
			fmt.Fprintf(stdout, "  team %s: %s became owner (it was the last owner)\n", team, owner)
		}
		return 0
	case "migrate":
		if len(args) > 1 {
			return fail(errors.New("usage: api admin migrate"))
		}
		if err := db.Migrate(ctx, e.Pool); err != nil {
			return fail(errors.New("the migrations could not be applied: " + err.Error()))
		}
		fmt.Fprintln(stdout, "migrations applied")
		return 0
	case "replay-audit":
		since, err := ParseReplayArgs(args[1:])
		if err != nil {
			return fail(err)
		}
		rep, err := ReplayAudit(ctx, e, stdin, since)
		PrintReplayReport(stdout, rep)
		if err != nil {
			return fail(err)
		}
		return 0
	default:
		fmt.Fprintln(stderr, usage)
		return 2
	}
}

// ParseDiagnosticsArgs reads --limit (default 10).
func ParseDiagnosticsArgs(args []string) (int, error) {
	fs, _ := newFlags("diagnostics")
	limit := fs.Int("limit", 10, "how many reports to show")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 || *limit < 1 || *limit > 200 {
		return 0, errors.New("usage: api admin diagnostics [--limit <1-200>]")
	}
	return *limit, nil
}

// ParseAccountLimitArgs reads an optional --set N (0 when absent: only print).
func ParseAccountLimitArgs(args []string) (int, error) {
	fs, _ := newFlags("account-limit")
	var set string
	fs.StringVar(&set, "set", "", "the new limit")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		return 0, errors.New("usage: api admin account-limit [--set <number>]")
	}
	if set == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(set)
	if err != nil || n < 1 {
		return 0, errors.New("--set must be a whole number of at least 1")
	}
	return n, nil
}

func parseEmailArg(name string, args []string) (string, error) {
	fs, _ := newFlags(name)
	var email string
	fs.StringVar(&email, "email", "", "email address of the account")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		return "", errors.New("usage: api admin " + name + " --email <address>")
	}
	if email == "" {
		return "", errors.New("--email is required")
	}
	return email, nil
}

// ParseReplayArgs reads --since (required): the time the backup was taken, RFC 3339.
func ParseReplayArgs(args []string) (time.Time, error) {
	fs, _ := newFlags("replay-audit")
	var since string
	fs.StringVar(&since, "since", "", "when the restored backup was taken (RFC 3339)")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 || since == "" {
		return time.Time{}, errors.New("usage: api admin replay-audit --since <RFC 3339 time>  (audit lines on standard input)")
	}
	t, err := time.Parse(time.RFC3339, since)
	if err != nil {
		return time.Time{}, errors.New("--since must be an RFC 3339 time such as 2026-11-20T03:00:00Z")
	}
	return t, nil
}
