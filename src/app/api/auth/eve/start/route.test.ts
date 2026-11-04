import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "./route";

void test("redirects SSO startup to the callback origin before setting a state cookie", async () => {
  const previousCallback = process.env.EVE_CALLBACK_URL;
  process.env.EVE_CALLBACK_URL = "http://localhost:3000/api/auth/eve/callback";
  try {
    for (const origin of ["http://127.0.0.1:3000", "http://localhost:3001"]) {
      const response = await GET(new Request(`${origin}/api/auth/eve/start?characterId=123`));
      assert.equal(response.status, 307);
      assert.equal(
        response.headers.get("location"),
        "http://localhost:3000/api/auth/eve/start?characterId=123",
      );
      assert.equal(response.headers.get("set-cookie"), null);
    }

    const activeSessionResponse = await GET(
      new Request(
        "http://127.0.0.1:3000/api/auth/eve/start?characterId=123",
        { headers: { cookie: "assembly_line_session=existing-session" } },
      ),
    );
    assert.equal(activeSessionResponse.status, 409);
    assert.equal(activeSessionResponse.headers.get("location"), null);
    assert.equal(activeSessionResponse.headers.get("set-cookie"), null);
    const activeSessionError = (await activeSessionResponse.json()) as { error: string };
    assert.match(activeSessionError.error, /current session cannot be transferred/);
  }
  finally {
    if (previousCallback === undefined) delete process.env.EVE_CALLBACK_URL;
    else process.env.EVE_CALLBACK_URL = previousCallback;
  }
});
