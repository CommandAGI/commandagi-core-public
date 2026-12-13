// The captions' golden frame (src/captions.test.ts): one take, its transcript in analysis/, an empty track of titles in
// front for the captions, and the platforms' 9:16 frame. On it the take fills the frame and follows its speaker: a cut
// from the left of the picture to the right at 1.5 s, as the founder video's shorts follow whoever speaks.
// footage/take.mp4 is made by the test (a grey picture with a dark figure left of the centre), not kept.
export default () => (
  <video name="Talk" width={1920} height={1080} fps={30}>
    <track name="Captions"></track>
    <track name="V1">
      <clip src="footage/take.mp4" start={0} in={1} out={4}>
        <override artboard="shorts" fitMode="fill">
          <keyframe property="transform.x" time={0} value={400} easing="hold" />
          <keyframe property="transform.x" time={1.5} value={-200} />
        </override>
      </clip>
    </track>
    <artboard name="shorts" width={1080} height={1920} />
  </video>
);
