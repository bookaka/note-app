package admin

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/term"

	"note/api/internal/auth"
)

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
		fmt.Fprintln(stderr, "usage: api admin <bootstrap|reset-password> ...")
		return 2
	}
	switch args[0] {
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
	default:
		fmt.Fprintln(stderr, "usage: api admin <bootstrap|reset-password> ...")
		return 2
	}
}
