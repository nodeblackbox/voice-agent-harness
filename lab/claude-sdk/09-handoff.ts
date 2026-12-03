/**
 * Lab 09: what the handoff writer makes of a real, messy voice conversation (the thinking-sound request of
 * 2026-12-03), compared with the short task the voice model sent. Uses ANTHROPIC_API_KEY from .env.
 * Run: npx tsx lab/claude-sdk/09-handoff.ts [model-id]
 */
import fs from 'node:fs'
import { generateText } from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { writeHandoff } from '../../src/core/claude/handoff'

const env = Object.fromEntries(
  fs.readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => /^([A-Z_]+)=(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2]])
)
const model = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(process.argv[2] ?? 'claude-haiku-5-5')

const task =
  'Work in D:\\Downloads\\thinkingSoundEffect only. Write a short script that synthesises a soft, looping "thinking" sound effect for a voice assistant UI. Make three loopable WAV variations: (1) a low rhythmic heartbeat-style pulse, (2) a softer, quieter idling hum, (3) a gentle pulse with a very slow pitch rise to suggest progress. Each should be about 2 seconds long, loop seamlessly with no click at the join, have a soft attack, stay quiet, and be easy to change (tempo, pitch, volume as settings at the top of the script). Put the WAV files in an output folder and a short README explaining how to regenerate them. Tell me the file names when done.'

const turns = [
  { role: 'user' as const, text: "I don't want it to be taking too long. Um, maybe I'm gonna need a, uh, you know, animation. So no, no, like a sound, like a sort of sound aspect to this, you know, implementation. to show its thinking. Also, might have to research the Grok version of the sound that you used to have. I kind of like that one. It really had a nice sound for like the paused sound." },
  { role: 'assistant' as const, text: "Yeah, a thinking sound is a smart move for voice, since silence feels like the call dropped. I didn't find the exact Grok thinking chime. For your build, I'd play a short loop only if the router says thinking is on, and fade it out the instant the first audio token arrives." },
  { role: 'user' as const, text: "Um, I don't know. I think maybe I should make my own, of course." },
  { role: 'assistant' as const, text: 'Honestly, that is the cleanest route. Keep it short and soft: a low, gentle pulse or a couple of airy tones that loop without a harsh start, then fade out fast when the reply begins.' },
  { role: 'user' as const, text: 'So maybe something like brum bum bum bum bum brum bum bum bum bum.' },
  { role: 'assistant' as const, text: 'Ha, I like that, a low rhythmic pulse, almost like a heartbeat or a soft engine idling. Keep the pulses even and fairly quiet, with a soft attack. Maybe let the pitch drift up very slightly over time so it feels like progress. Mechanical like a hum, or organic like a heartbeat?' },
  { role: 'user' as const, text: "Yeah, but I want to get like a Claude code session to be able to generate it for me and make me, uh, you know, versions of this." },
  { role: 'user' as const, text: "I guess, yeah, it should work inside that project itself. And yeah, I mean, I guess we're gonna get some versions. I do have like an implementation where I can see this stuff using this UI right now. Maybe I want to be able to make it so that we could see different versions, um, so we maybe have it so it does a couple different versions. And then later on, I'll do some stuff with the thinking. I do maybe want to maybe have like a toggle as well to have a thinking thingy in this UI." }
]

const t0 = Date.now()
const r = await writeHandoff(
  { task, turns, project: 'thinkingSoundEffect', session: { name: 'thinking sound', workspace: 'D:\\Downloads\\thinkingSoundEffect', external: true, isNew: true } },
  async (system, prompt) => (await generateText({ model, system, prompt, maxOutputTokens: 1400, temperature: 0.2 })).text
)
console.log(`rewritten=${r.rewritten} ${Date.now() - t0} ms, ${task.length} -> ${r.text.length} chars${r.error ? ` error=${r.error}` : ''}\n`)
console.log(r.text)
