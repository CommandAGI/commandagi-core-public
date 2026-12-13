// Launch: a video in code. The video editor writes each edit to this file; edit it here as well.
// Media are files named by their path from this file; times are seconds.
export default () => (
  <video name="Launch" width={1920} height={1080} fps={30} background="#141412">
    <track name="V4 · Titles" height={68}>
      <title
        text="Hello"
        name="Hello"
        start={0.5}
        duration={4.2}
        fontSize={84}
        color="#0f0f0d"
        align="left"
        typewriter={0.9}
        y={210}
      >
        <intro preset="rise" duration={0.46} />
        <outro preset="fade" duration={0.4} />
      </title>
    </track>
    <track name="V3 · Overlays">
      <shape
        kind="rect"
        fill="#d8d8d2"
        name="Overlay 1"
        start={0.9}
        duration={2.2}
        opacity={0.62}
        blendMode="screen"
        x={-380}
        y={-150}
        scaleX={0.3}
        scaleY={0.3}
        rotation={-18}
      >
        <intro preset="rise" duration={0.34} />
        <outro preset="fade" duration={0.3} />
      </shape>
      <shape
        kind="ellipse"
        fill="#d8d8d2"
        name="Overlay 2"
        start={3.8}
        duration={2.2}
        opacity={0.62}
        blendMode="overlay"
      >
        <transition kind="iris" duration={0.42} />
        <intro preset="slideL" duration={0.34} />
        <outro preset="slideR" duration={0.3} />
      </shape>
      <shape kind="arrow" fill="#d8d8d2" name="Overlay 3" start={7} duration={2} blendMode="softLight" />
    </track>
    <track name="V2 · Grade" height={52}>
      <adjustment name="Cold open grade" start={0} duration={7.5}>
        <effect type="brightnessContrast" brightness={-0.03} contrast={0.08} />
        <effect type="vignette" amount={0.2} radius={0.8} />
      </adjustment>
    </track>
    <track name="V1 · Plates">
      <shape kind="triangle" fill="#5c5c56" name="Plate 1" start={0} duration={7.5} fitMode="stretch">
        <transition kind="crossDissolve" duration={0.42} />
        <effect type="glow" amount={0.18} radius={0.4} />
      </shape>
    </track>
    <track name="M1 · Score" kind="midi">
      <midi name="Score" start={0} duration={7.5} volume={0.7}>
        <note pitch={36} start={0} duration={0.4731} velocity={0.6} />
        <note pitch={39} start={0.5769} duration={0.4731} velocity={0.74} />
        <note pitch={43} start={1.1538} duration={0.4731} velocity={0.88} />
        <note pitch={46} start={1.7307} duration={0.4731} velocity={0.6} />
        <note pitch={36} start={2.3076} duration={0.4731} velocity={0.74} />
        <note pitch={39} start={2.8845} duration={0.4731} velocity={0.88} />
        <note pitch={43} start={3.4614} duration={0.4731} velocity={0.6} />
        <note pitch={46} start={4.0383} duration={0.4731} velocity={0.74} />
      </midi>
    </track>
    <track name="M2 · Pulse" kind="midi" height={48}>
      <midi name="Pulse" start={0.26666666666666666} duration={7.2} instrument="synthPad" gain={0.5}>
        <note pitch={36} start={0} duration={0.4731} velocity={0.6} />
        <note pitch={39} start={0.5769} duration={0.4731} velocity={0.74} />
        <note pitch={43} start={1.1538} duration={0.4731} velocity={0.88} />
        <note pitch={46} start={1.7307} duration={0.4731} velocity={0.6} />
      </midi>
    </track>
    <marker name="Cold open" time={0} color="#87867d" />
    <marker name="Close" time={4} color="#87867d" />
  </video>
);
