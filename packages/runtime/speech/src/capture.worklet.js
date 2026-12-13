/**
 * The microphone tap (an AudioWorklet): posts the first channel to the page in blocks of about 0.1 s at the context's
 * rate. A worklet module is a script, so it is a file of the page's own origin (dist-apps/speech/capture.js).
 */
class Capture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.block = new Float32Array(Math.round(sampleRate / 10));
        this.n = 0;
    }
    process(inputs) {
        const ch = inputs[0]?.[0];
        if (ch)
            for (let i = 0; i < ch.length; i++) {
                this.block[this.n++] = ch[i];
                if (this.n === this.block.length) {
                    this.port.postMessage(this.block.slice());
                    this.n = 0;
                }
            }
        return true;
    }
}
registerProcessor('commandagi-capture', Capture);
