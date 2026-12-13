jest.mock("./config", () => ({
  getApiKey: jest.fn(async () => "cagi_owner"),
  getBaseUrl: jest.fn(async () => "https://api.example.test/"),
}));

import { CommandAGIMobilePushBackend, makeCommandAGIMobilePushBackend } from "./mobilePushBackend";

const enrollment = {
  enrollmentId: "mobile-push-enrollment-00000000-0000-4000-8000-000000000001",
  embodimentId: "phone-1",
  projectId: "5f93f2c5-b987-48fe-a61e-19b1ddba69c2",
  platform: "android" as const,
  generation: 1,
  previewMode: "generic" as const,
  soundEnabled: false,
  status: "active" as const,
  createdAt: 1,
  updatedAt: 1,
};

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("CommandAGIMobilePushBackend", () => {
  it("sends the token only in an authenticated enrollment request and returns metadata", async () => {
    const fetchImpl = jest.fn(async () => response({ enrollment }, 201));
    const backend = new CommandAGIMobilePushBackend({ fetchImpl: fetchImpl as typeof fetch });
    const input = {
      embodimentId: enrollment.embodimentId,
      projectId: enrollment.projectId,
      token: "ExpoPushToken[secret-token-material]",
      platform: enrollment.platform,
      previewMode: enrollment.previewMode,
      soundEnabled: false,
    };

    await expect(backend.enroll(input)).resolves.toEqual(enrollment);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example.test/v1/me/mobile-push-enrollments",
      expect.objectContaining({
        method: "POST",
        headers: {
          authorization: "Bearer cagi_owner",
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      }),
    );
    expect(JSON.stringify(await backend.enroll(input))).not.toContain(input.token);
  });

  it("uses exact escaped enrollment routes for policy, rotation, and revocation", async () => {
    const fetchImpl = jest.fn(async () => response({ enrollment }));
    const backend = new CommandAGIMobilePushBackend({ fetchImpl: fetchImpl as typeof fetch });
    const id = "mobile-push-enrollment:id";

    await backend.updatePolicy(id, { previewMode: "full", soundEnabled: true });
    await backend.rotate(id, {
      projectId: enrollment.projectId,
      token: "ExpoPushToken[rotated-secret]",
    });
    await backend.revoke(id);

    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([
      [
        "https://api.example.test/v1/me/mobile-push-enrollments/mobile-push-enrollment%3Aid",
        "PATCH",
      ],
      [
        "https://api.example.test/v1/me/mobile-push-enrollments/mobile-push-enrollment%3Aid/rotate",
        "POST",
      ],
      [
        "https://api.example.test/v1/me/mobile-push-enrollments/mobile-push-enrollment%3Aid",
        "DELETE",
      ],
    ]);
  });

  it("requires authentication and returns bounded server error codes without response secrets", async () => {
    const unauthenticated = makeCommandAGIMobilePushBackend({
      apiKey: async () => null,
      baseUrl: async () => "https://api.example.test",
      fetchImpl: jest.fn() as typeof fetch,
    });
    await expect(
      unauthenticated.enroll({
        embodimentId: "phone-1",
        projectId: enrollment.projectId,
        token: "ExpoPushToken[secret]",
        platform: "android",
        previewMode: "generic",
        soundEnabled: false,
      }),
    ).rejects.toThrow("mobile_push_authentication_required");

    const failed = makeCommandAGIMobilePushBackend({
      apiKey: async () => "cagi_owner",
      baseUrl: async () => "https://api.example.test",
      fetchImpl: jest.fn(async () =>
        response({ error: "mobile_push_enrollment_limit", token: "must-not-surface" }, 429),
      ) as typeof fetch,
    });
    await expect(
      failed.enroll({
        embodimentId: "phone-1",
        projectId: enrollment.projectId,
        token: "ExpoPushToken[secret]",
        platform: "android",
        previewMode: "generic",
        soundEnabled: false,
      }),
    ).rejects.toThrow("mobile_push_enrollment_limit");
  });

  it("rejects oversized or malformed backend responses", async () => {
    const oversized = new CommandAGIMobilePushBackend({
      apiKey: async () => "cagi_owner",
      baseUrl: async () => "https://api.example.test",
      fetchImpl: jest.fn(async () => new Response("x".repeat(64 * 1024 + 1))) as typeof fetch,
    });
    await expect(oversized.revoke(enrollment.enrollmentId)).rejects.toThrow(
      "mobile_push_backend_response_invalid",
    );

    const malformed = new CommandAGIMobilePushBackend({
      apiKey: async () => "cagi_owner",
      baseUrl: async () => "https://api.example.test",
      fetchImpl: jest.fn(async () => new Response("{")) as typeof fetch,
    });
    await expect(malformed.revoke(enrollment.enrollmentId)).rejects.toThrow(
      "mobile_push_backend_response_invalid",
    );
  });
});
