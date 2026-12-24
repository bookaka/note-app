/** The catalog message to show for an error from the store, the session or the server. */
import type { MessageKey } from "./i18n";
import { FolderCycleError, FolderInTrashError } from "./store/folders";
import { PageCycleError } from "./store/pages";
import { InvalidTaskError } from "./store/tasks";
import { InvalidNameError, InvalidTagError, InvalidTitleError } from "./store/text";
import {
  ApiError,
  InsecureServerError,
  NetworkError,
  SessionEndedError,
  UpgradeRequiredError,
} from "./sync/api";
import { InvalidEmailError } from "./sync/session";

/** Server error codes with a message of their own. */
const API_CODES: Record<string, MessageKey> = {
  current_password_wrong: "currentPasswordWrong",
  invitation_invalid: "invitationInvalid",
  account_limit_reached: "accountLimitReached",
  account_exists: "accountExists",
  email_link_invalid: "emailLinkInvalid",
  team_limit_reached: "teamLimitReached",
  invitation_limit_reached: "invitationLimitReached",
  already_member: "alreadyMember",
  last_owner: "lastOwner",
  not_owner: "notOwner",
  share_unavailable: "shareUnavailable",
};

export function errorKey(error: unknown): MessageKey {
  if (error instanceof FolderCycleError || error instanceof PageCycleError)
    return "cannotMoveIntoItself";
  if (error instanceof FolderInTrashError) return "folderInTrash";
  if (error instanceof InvalidNameError) return "nameTooLong";
  if (error instanceof InvalidTagError) return "tooManyTags";
  if (error instanceof InvalidTitleError) return "titleTooLong";
  if (error instanceof InvalidTaskError) return "invalidTask";
  if (error instanceof SessionEndedError) return "sessionEnded";
  if (error instanceof UpgradeRequiredError) return "updateRequired";
  if (error instanceof NetworkError) return "serverUnreachable";
  if (error instanceof InsecureServerError) return "insecureServer";
  if (error instanceof InvalidEmailError) return "invalidEmail";
  if (error instanceof ApiError) {
    const byCode = API_CODES[error.code];
    if (byCode) return byCode;
    if (error.status === 401) return "wrongEmailOrPassword";
    if (error.status === 429) return "tooManyAttempts";
    if (error.status === 400) return "checkWhatYouTyped";
  }
  return "somethingWentWrong";
}
