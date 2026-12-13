/**
 * Turns the control actions the platform sends down into short human instructions (and spoken
 * phrases) shown on screen — the "human is the actuator" model. Shared by the mobile Worker screen and
 * the web Worker-mode surface so both phrase the same action identically.
 */
export function humanText(action: string, payload: Record<string, unknown>): string {
  switch (action) {
    case "move":
      return "MOVE FORWARD";
    case "back":
      return "MOVE BACKWARD";
    case "turn":
      return payload.dir === "right" ? "TURN RIGHT" : "TURN LEFT";
    case "stop":
      return "STOP";
    case "reset":
      return "RETURN TO START";
    case "look":
      return payload.dir === "down"
        ? "LOOK DOWN"
        : payload.dir === "up"
          ? "LOOK UP"
          : "LOOK AROUND";
    case "grab":
      return "GRAB";
    case "release":
      return "RELEASE";
    default:
      return action.replace(/_/g, " ").toUpperCase();
  }
}

export function spokenText(action: string, payload: Record<string, unknown>): string {
  switch (action) {
    case "move":
      return "Move forward";
    case "back":
      return "Move backward";
    case "turn":
      return payload.dir === "right" ? "Turn right" : "Turn left";
    case "stop":
      return "Stop";
    case "reset":
      return "Return to start";
    case "look":
      return payload.dir === "down"
        ? "Look down"
        : payload.dir === "up"
          ? "Look up"
          : "Look around";
    case "grab":
      return "Grab";
    case "release":
      return "Release";
    default:
      return action.replace(/_/g, " ");
  }
}
