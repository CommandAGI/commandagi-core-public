import { humanText, spokenText } from "./instructions";

describe("humanText", () => {
  it("maps the core locomotion actions", () => {
    expect(humanText("move", {})).toBe("MOVE FORWARD");
    expect(humanText("back", {})).toBe("MOVE BACKWARD");
    expect(humanText("stop", {})).toBe("STOP");
    expect(humanText("reset", {})).toBe("RETURN TO START");
  });

  it("respects the turn direction (left is the default)", () => {
    expect(humanText("turn", { dir: "right" })).toBe("TURN RIGHT");
    expect(humanText("turn", { dir: "left" })).toBe("TURN LEFT");
    expect(humanText("turn", {})).toBe("TURN LEFT");
  });

  it("respects the look direction with a sensible default", () => {
    expect(humanText("look", { dir: "up" })).toBe("LOOK UP");
    expect(humanText("look", { dir: "down" })).toBe("LOOK DOWN");
    expect(humanText("look", {})).toBe("LOOK AROUND");
  });

  it("maps gripper actions", () => {
    expect(humanText("grab", {})).toBe("GRAB");
    expect(humanText("release", {})).toBe("RELEASE");
  });

  it("falls back to a humanized, upper-cased action name", () => {
    expect(humanText("open_door", {})).toBe("OPEN DOOR");
  });
});

describe("spokenText", () => {
  it("maps known actions to natural phrases", () => {
    expect(spokenText("move", {})).toBe("Move forward");
    expect(spokenText("back", {})).toBe("Move backward");
    expect(spokenText("turn", { dir: "right" })).toBe("Turn right");
    expect(spokenText("turn", {})).toBe("Turn left");
    expect(spokenText("stop", {})).toBe("Stop");
    expect(spokenText("reset", {})).toBe("Return to start");
    expect(spokenText("look", { dir: "down" })).toBe("Look down");
    expect(spokenText("grab", {})).toBe("Grab");
    expect(spokenText("release", {})).toBe("Release");
  });

  it("falls back to a humanized action name", () => {
    expect(spokenText("open_door", {})).toBe("open door");
  });
});
