import { scoreNotes, type WrittenScore } from "../../../../shared/life-score";
import type { LifeCreation } from "../../../../shared/personal-life";

/** Schedule only on a user gesture. All parts share the same origin, including
 * initial silence, extensions and the final rests when a single row is selected. */
export function scheduleScore(audio:BaseAudioContext,
  input:WrittenScore | Extract<LifeCreation,{type:"score"}>,part=-1) {
  const score:WrittenScore="parts" in input?input:
    {beats:input.beats,bpm:input.bpm,parts:[{name:"",line:input.melody}]};
  if(score.bpm<40 || score.bpm>210 || !Number.isFinite(score.bpm) ||
    score.parts.length>4 || !score.parts.every(p=>/^[0-7-]{3,64}$/u.test(p.line) && p.line.length===score.beats))
    throw Error("Invalid preview");
  const notes=scoreNotes(score).filter(n=>part===-1 || n.part===part);
  if(!notes.length)throw Error("Empty part");
  const beat=60/score.bpm,start=audio.currentTime+.045;
  const last=notes.reduce((a,b)=>a.start+a.length>b.start+b.length?a:b);
  const level=.075/Math.sqrt(part===-1?score.parts.length:1);
  const buses=score.parts.map((_,i)=>{
    if(part!==-1 || score.parts.length===1 || !audio.createStereoPanner)return audio.destination;
    const pan=audio.createStereoPanner();
    pan.pan.value=.8*i/(score.parts.length-1)-.4;
    pan.connect(audio.destination);
    return pan;
  });
  let tail!:OscillatorNode;
  for(const n of notes){
    const voice=audio.createOscillator(),gain=audio.createGain();
    const when=start+n.start*beat,duration=beat*n.length;
    voice.frequency.value=[0,261.63,293.66,329.63,349.23,392,440,493.88][n.pitch];
    voice.type=n.part%2?"triangle":"sine";
    gain.gain.setValueAtTime(0,when);
    gain.gain.linearRampToValueAtTime(level,when+.014);
    if(n.length>1)gain.gain.linearRampToValueAtTime(level*.58,when+duration-.18*beat);
    gain.gain.exponentialRampToValueAtTime(.0001,when+duration-.06*beat);
    gain.gain.setValueAtTime(0,when+duration-.04*beat);
    voice.connect(gain);gain.connect(buses[n.part]);
    voice.start(when);voice.stop(n===last?start+score.beats*beat:when+duration-.03*beat);
    if(n===last)tail=voice;
  }
  return tail;
}
