package signup

import (
	"strings"

	"note/api/internal/mail"
)

// The emails, in the person's language. They hold nothing typed by the person who asked (only the
// address it is sent to), so the form cannot be used to send someone a text of one's own.

func text(lines ...string) string { return strings.Join(lines, "\n") + "\n" }

func signUpMail(lang, to, link string) mail.Message {
	if lang == "vi" {
		return mail.Message{To: to, Subject: "Tạo tài khoản calmnote", Text: text(
			"Chào bạn,",
			"",
			"Mở liên kết này để chọn mật khẩu và tạo tài khoản calmnote:",
			"",
			link,
			"",
			"Liên kết dùng được trong 24 giờ và chỉ một lần.",
			"Nếu bạn không yêu cầu, hãy bỏ qua email này: chưa có tài khoản nào được tạo.",
		)}
	}
	return mail.Message{To: to, Subject: "Create your calmnote account", Text: text(
		"Hello,",
		"",
		"Open this link to choose a password and create your calmnote account:",
		"",
		link,
		"",
		"The link works for 24 hours and only once.",
		"If you did not ask for this, ignore this email: no account has been created.",
	)}
}

func existsMail(lang, to, webURL string) mail.Message {
	if lang == "vi" {
		return mail.Message{To: to, Subject: "Bạn đã có tài khoản calmnote", Text: text(
			"Chào bạn,",
			"",
			"Có người vừa đăng ký calmnote bằng địa chỉ này, nhưng địa chỉ đã có tài khoản.",
			"Bạn có thể đăng nhập, hoặc bấm \"Quên mật khẩu\" ở trang đăng nhập:",
			"",
			webURL+"/#/login",
			"",
			"Nếu không phải bạn, hãy bỏ qua email này: không có gì thay đổi.",
		)}
	}
	return mail.Message{To: to, Subject: "You already have a calmnote account", Text: text(
		"Hello,",
		"",
		"Someone tried to sign up for calmnote with this address, but it has an account already.",
		"You can sign in, or choose \"Forgot password\" on the sign-in page:",
		"",
		webURL+"/#/login",
		"",
		"If this was not you, ignore this email: nothing has changed.",
	)}
}

func resetMail(lang, to, link string) mail.Message {
	if lang == "vi" {
		return mail.Message{To: to, Subject: "Đặt lại mật khẩu calmnote", Text: text(
			"Chào bạn,",
			"",
			"Mở liên kết này để chọn mật khẩu mới:",
			"",
			link,
			"",
			"Liên kết dùng được trong 1 giờ và chỉ một lần. Đổi xong, mọi thiết bị sẽ phải đăng nhập lại.",
			"Nếu bạn không yêu cầu, hãy bỏ qua email này: mật khẩu vẫn như cũ.",
		)}
	}
	return mail.Message{To: to, Subject: "Reset your calmnote password", Text: text(
		"Hello,",
		"",
		"Open this link to choose a new password:",
		"",
		link,
		"",
		"The link works for 1 hour and only once. Afterwards every device has to sign in again.",
		"If you did not ask for this, ignore this email: your password stays as it is.",
	)}
}
