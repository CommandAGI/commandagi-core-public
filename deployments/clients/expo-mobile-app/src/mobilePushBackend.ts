import type {
  MobilePushEnrollmentInput,
  MobilePushEnrollmentView,
  MobilePushNotificationsBackend,
  MobilePushPreviewMode,
} from "../modules/commandagi-edge";
import { getApiKey, getBaseUrl } from "./config";

const MAX_RESPONSE_BYTES = 64 * 1024;
const ENROLLMENTS_PATH = "/v1/me/mobile-push-enrollments";

export interface CommandAGIMobilePushBackendOptions {
  fetchImpl?: typeof fetch;
  apiKey?: () => Promise<string | null>;
  baseUrl?: () => Promise<string>;
}

/**
 * Authenticated owner enrollment client.
 *
 * The Expo token is passed directly into one bounded request body. It is never retained, returned,
 * logged, placed in an error, or copied into controller status.
 */
export class CommandAGIMobilePushBackend implements MobilePushNotificationsBackend {
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey: () => Promise<string | null>;
  private readonly baseUrl: () => Promise<string>;

  constructor(options: CommandAGIMobilePushBackendOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiKey = options.apiKey ?? getApiKey;
    this.baseUrl = options.baseUrl ?? getBaseUrl;
  }

  async enroll(input: MobilePushEnrollmentInput): Promise<MobilePushEnrollmentView> {
    return this.enrollmentRequest(ENROLLMENTS_PATH, "POST", input);
  }

  async updatePolicy(
    enrollmentId: string,
    policy: { previewMode: MobilePushPreviewMode; soundEnabled: boolean },
  ): Promise<MobilePushEnrollmentView> {
    return this.enrollmentRequest(
      `${ENROLLMENTS_PATH}/${encodeURIComponent(enrollmentId)}`,
      "PATCH",
      policy,
    );
  }

  async rotate(
    enrollmentId: string,
    input: { projectId: string; token: string },
  ): Promise<MobilePushEnrollmentView> {
    return this.enrollmentRequest(
      `${ENROLLMENTS_PATH}/${encodeURIComponent(enrollmentId)}/rotate`,
      "POST",
      input,
    );
  }

  async revoke(enrollmentId: string): Promise<void> {
    await this.request(`${ENROLLMENTS_PATH}/${encodeURIComponent(enrollmentId)}`, "DELETE");
  }

  private async enrollmentRequest(
    path: string,
    method: "POST" | "PATCH",
    body: unknown,
  ): Promise<MobilePushEnrollmentView> {
    const value = await this.request(path, method, body);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("mobile_push_backend_response_invalid");
    }
    return (value as { enrollment?: MobilePushEnrollmentView })
      .enrollment as MobilePushEnrollmentView;
  }

  private async request(path: string, method: string, body?: unknown): Promise<unknown> {
    const [key, base] = await Promise.all([this.apiKey(), this.baseUrl()]);
    if (!key) throw new Error("mobile_push_authentication_required");
    const response = await this.fetchImpl(`${base.replace(/\/$/u, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
      throw new Error("mobile_push_backend_response_invalid");
    }
    let value: unknown = {};
    if (text) {
      try {
        value = JSON.parse(text);
      } catch {
        throw new Error("mobile_push_backend_response_invalid");
      }
    }
    if (!response.ok) {
      const code =
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        typeof (value as { error?: unknown }).error === "string"
          ? (value as { error: string }).error
          : "mobile_push_backend_failed";
      throw new Error(code);
    }
    return value;
  }
}

export function makeCommandAGIMobilePushBackend(
  options: CommandAGIMobilePushBackendOptions = {},
): MobilePushNotificationsBackend {
  return new CommandAGIMobilePushBackend(options);
}
