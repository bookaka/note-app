import { describe, expect, it } from "vitest";
import { errorKey } from "./errors";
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

describe("errorKey", () => {
  it("maps each store error to its catalog message", () => {
    expect(errorKey(new FolderCycleError())).toBe("cannotMoveIntoItself");
    expect(errorKey(new FolderInTrashError())).toBe("folderInTrash");
    expect(errorKey(new InvalidNameError())).toBe("nameTooLong");
    expect(errorKey(new InvalidTagError("x"))).toBe("tooManyTags");
    expect(errorKey(new InvalidTitleError())).toBe("titleTooLong");
    expect(errorKey(new Error("disk"))).toBe("somethingWentWrong");
    expect(errorKey("not an error")).toBe("somethingWentWrong");
  });

  it("maps session and server errors to their catalog messages", () => {
    expect(errorKey(new SessionEndedError())).toBe("sessionEnded");
    expect(errorKey(new UpgradeRequiredError())).toBe("updateRequired");
    expect(errorKey(new NetworkError())).toBe("serverUnreachable");
    expect(errorKey(new InsecureServerError())).toBe("insecureServer");
    expect(errorKey(new InvalidEmailError())).toBe("invalidEmail");
    expect(errorKey(new ApiError(401, "unauthenticated"))).toBe("wrongEmailOrPassword");
    expect(errorKey(new ApiError(429, "rate_limited", 5000))).toBe("tooManyAttempts");
    expect(errorKey(new ApiError(400, "validation_failed"))).toBe("checkWhatYouTyped");
    expect(errorKey(new ApiError(403, "current_password_wrong"))).toBe("currentPasswordWrong");
    expect(errorKey(new ApiError(500, "internal"))).toBe("somethingWentWrong");
  });
});
