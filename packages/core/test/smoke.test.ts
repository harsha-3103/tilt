import { expect, it } from "vitest";
import { APP_NAME } from "../src/index";

it("exports the product name", () => {
  expect(APP_NAME).toBe("Tilt");
});
