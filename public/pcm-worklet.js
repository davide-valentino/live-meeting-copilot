/**
 * Captures mono Float32 audio from the microphone and posts Int16 PCM
 * chunks to the main thread, ready to send to Deepgram as linear16.
 */
class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // ~43ms at 48kHz. Small enough for low latency, large enough to keep
    // WebSocket message overhead low.
    this.buffer = new Float32Array(2048);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];

    if (!channel) {
      return true;
    }

    for (let i = 0; i < channel.length; i += 1) {
      this.buffer[this.offset] = channel[i];
      this.offset += 1;

      if (this.offset === this.buffer.length) {
        const pcm = new Int16Array(this.buffer.length);
        for (let j = 0; j < this.buffer.length; j += 1) {
          const sample = Math.max(-1, Math.min(1, this.buffer[j]));
          pcm[j] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        }
        this.port.postMessage(pcm.buffer, [pcm.buffer]);
        this.offset = 0;
      }
    }

    return true;
  }
}

registerProcessor("pcm-processor", PcmProcessor);
