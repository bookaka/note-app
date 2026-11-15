/** The catalog message to show for an error from the store, the session or the server. */
import type { MessageKey } from "./i18n";
import { FolderCycleError, FolderInTrashError } from "./store/folders";
import { InvalidNameError, InvalidTagError, InvalidTitleError } from "./store/text";
import {
  ApiError,
  InsecureServerError,
  NetworkError,
  SessionEndedError,
  UpgradeRequiredError,
} from "./sync/api";
import { InvalidEmailError } from "./sync/session";

export function errorKey(error: unknown): MessageKey {
  if (error instanceof FolderCycleError) return "cannotMoveIntoItself";
  if (error instanceof FolderInTrashError) return "folderInTrash";
  if (error instanceof InvalidNameError) return "nameTooLong";
  if (error instanceof InvalidTagError) return "tooManyTags";
  if (error instanceof InvalidTitleError) return "titleTooLong";
  if (error instanceof SessionEndedError) return "sessionEnded";
  if (error instanceof UpgradeRequiredError) return "updateRequired";
  if (error instanceof NetworkError) return "serverUnreachable";
  if (error instanceof InsecureServerError) return "insecureServer";
  if (error instanceof InvalidEmailError) return "invalidEmail";
  if (error instanceof ApiError) {
    if (error.code === "current_password_wrong") return "currentPasswordWrong";
    if (error.status === 401) return "wrongEmailOrPassword";
    if (error.status === 429) return "tooManyAttempts";
    if (error.status === 400) return "checkWhatYouTyped";
  }
  return "somethingWentWrong";
}
