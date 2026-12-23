'use strict';
// 강한 소음 제거(RNNoise). 부품은 @jitsi/rnnoise-wasm 0.2.1 의 rnnoise-sync.js 이고, 실제 처리는 rnnoise-worklet.js 가 한다.
// window.createStrongNoise(audioContext, micStream) => 소음이 제거된 MediaStream(오디오 트랙 1개)
{
  let own = null; // 스피커가 48kHz 가 아닐 때 쓰는 전용 48kHz 처리기
  const ready = new WeakMap();
  window.createStrongNoise = async (audioContext, micStream) => {
    const c = audioContext.sampleRate === 48000 ? audioContext : (own ||= new AudioContext({ sampleRate: 48000 }));
    if (!ready.has(c)) {
      const p = c.audioWorklet.addModule('rnnoise-worklet.js');
      ready.set(c, p); p.catch(() => ready.delete(c));
    }
    await ready.get(c);
    const node = new AudioWorkletNode(c, 'rnnoise', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    const src = c.createMediaStreamSource(micStream), dest = new MediaStreamAudioDestinationNode(c, { channelCount: 1 });
    src.connect(node).connect(dest);
    const track = dest.stream.getAudioTracks()[0], stop = track.stop.bind(track);
    const end = () => { src.disconnect(); node.disconnect(); node.port.postMessage('stop'); };
    track.stop = () => { if (track.readyState === 'live') end(); stop(); }; // 마이크를 끄면 처리기도 함께 정리한다
    try {
      await new Promise((ok, no) => {
        node.onprocessorerror = () => no(new Error('RNNoise 처리기 오류'));
        c.resume().then(() => setTimeout(ok, 50), no); // 처리기가 바로 멈추면 여기서 알아챈다
      });
    } catch (e) { track.stop(); throw e; }
    return dest.stream;
  };
}
