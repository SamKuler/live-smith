import assert from "node:assert/strict";
import test from "node:test";
import { Validator } from "@cfworker/json-schema";

import { murekaExtensionTools, parseMurekaExtensionTool } from "../../../src/plugins/builtins/mureka-tools.js";
import { murekaPlugin } from "../../../src/plugins/builtins/mureka.js";

const service = {
  id: "mureka-main", name: "Mureka main", pluginId: murekaPlugin.id,
  provider: "mureka" as const,
};

test("Mureka Plugin exposes separate lyric and literal-lyrics song tools", () => {
  const tools = murekaExtensionTools([service]);
  assert.deepEqual(tools.map((tool) => tool.function.name), [
    "generate_lyrics",
    "generate_song_from_lyrics",
  ]);
  assert.match(JSON.stringify(tools), /mureka-main/);
  assert.deepEqual(parseMurekaExtensionTool("generate_lyrics", JSON.stringify({
    connectionId: service.id,
    prompt: "A hopeful night-drive song",
  })), {
    kind: "generate_lyrics",
    connectionId: service.id,
    prompt: "A hopeful night-drive song",
  });
  assert.deepEqual(parseMurekaExtensionTool("generate_song_from_lyrics", JSON.stringify({
    connectionId: service.id,
    lyrics: "[Verse]\nCity lights",
    prompt: "future garage",
    gender: "female",
  })), {
    kind: "generate_song_from_lyrics",
    connectionId: service.id,
    lyrics: "[Verse]\nCity lights",
    prompt: "future garage",
    gender: "female",
  });
});

test("Mureka Plugin rejects cross-tool fields and bounded text overflow", () => {
  assert.throws(() => parseMurekaExtensionTool("generate_lyrics", JSON.stringify({
    connectionId: service.id,
    prompt: "Brief",
    apiKey: "secret",
  })));
  assert.throws(() => parseMurekaExtensionTool("generate_song_from_lyrics", JSON.stringify({
    connectionId: service.id,
    lyrics: "x".repeat(5001),
  })));
  assert.throws(() => parseMurekaExtensionTool("generate_song_from_lyrics", JSON.stringify({
    connectionId: service.id,
    lyrics: "Lyrics",
    gender: "unknown",
  })));
});

test("Mureka tool schemas and parsers share the prompt boundary for each generation mode", () => {
  const plugin = murekaPlugin.tools;
  const o2 = { ...service, id: "mureka-o2", modelId: "mureka-o2" };
  const services = [service, o2];
  const tools = plugin.tools(services);
  for (const [name, fields, maximum] of [
    ["generate_music", { instrumental: false }, 2000],
    ["generate_music", { instrumental: true }, 1024],
    ["generate_song_from_lyrics", { lyrics: "Verse" }, 1024],
  ] as const) {
    const schema = tools.find((tool) => tool.function.name === name)!.function.parameters!;
    const validator = new Validator(schema as never);
    const args = { connectionId: service.id, ...fields, prompt: "🎵".repeat(maximum) };
    assert.equal(validator.validate(args).valid, true, `${name} ${JSON.stringify(fields)} accepts ${maximum} code points`);
    const parsed = plugin.parse(name, JSON.stringify(args), services);
    assert.deepEqual(parsed, { kind: name, ...args });

    const oversized = { ...args, prompt: args.prompt + "🎵" };
    assert.equal(validator.validate(oversized).valid, false);
    assert.throws(() => plugin.parse(name, JSON.stringify(oversized), services));
  }
});

test("Mureka's tool schema and parser keep o2 available for songs and exclude instrumentals", () => {
  const o2 = { ...service, modelId: "mureka-o2" };
  const plugin = murekaPlugin.tools;
  const schema = plugin.tools([o2]).find((tool) => tool.function.name === "generate_music")!.function.parameters!;
  const validator = new Validator(schema as never);
  const song = { connectionId: o2.id, prompt: "City lights", instrumental: false };
  const instrumental = { ...song, instrumental: true };
  assert.equal(validator.validate(song).valid, true);
  assert.equal(validator.validate(instrumental).valid, false);
  assert.throws(() => plugin.parse("generate_music", JSON.stringify(instrumental), [o2]), /model.*instrumental/i);
});
