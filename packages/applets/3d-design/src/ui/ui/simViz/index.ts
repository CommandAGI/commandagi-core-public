// Side-effect barrel: importing this registers every sim-viz module. Viewport imports it once. New viz
// modules add a line here (the ONLY shared edit — the module bodies themselves are independent files).
import "./molecule";
import "./volumeField";
import "./fieldLines";
import "./particles";
import "./beams";
