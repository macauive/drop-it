import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestCaptureTitle } from "../web/capture-title.js";

test("capture titles use supplied text or a safe hostname without claiming page content", () => {
  assert.equal(
    suggestCaptureTitle(
      "\n  Invoice   checklist \nDetails",
      "https://example.com/private?token=hidden",
    ),
    "Invoice checklist",
  );
  assert.equal(
    suggestCaptureTitle("", "https://example.com/private?token=hidden"),
    "example.com",
  );
  assert.equal(
    suggestCaptureTitle("", "https://user:password@example.com"),
    "",
  );
  assert.equal(suggestCaptureTitle("", "javascript:alert(1)"), "");
  assert.equal(
    suggestCaptureTitle("", "https://", "receipt.png"),
    "receipt.png",
  );
  assert.equal(suggestCaptureTitle("x".repeat(250), "").length, 200);
});
