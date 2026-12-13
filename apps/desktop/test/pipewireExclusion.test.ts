import { describe, expect, it } from 'vitest';
import {
  listPipeWireAudioApps,
  planPipeWireExclusionLinks,
} from '../electron/pipewireExclusion.js';

describe('PipeWire self-exclusion loopback planner', () => {
  it('excludes NullMesh playback by direct PID, client PID, and app name while linking external streams', () => {
    const captureSinkName = 'nullmesh_cap_1234';
    const dump = [
      // Clients
      {
        id: 10,
        type: 'PipeWire:Interface:Client',
        info: { props: { 'application.process.id': 2002, 'application.name': 'Chromium' } },
      },
      {
        id: 11,
        type: 'PipeWire:Interface:Client',
        info: { props: { 'application.process.id': 3003, 'application.name': 'Firefox' } },
      },
      // Capture sink node + FL/FR input ports
      {
        id: 100,
        type: 'PipeWire:Interface:Node',
        info: { props: { 'node.name': captureSinkName, 'media.class': 'Audio/Sink' } },
      },
      {
        id: 101,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'input', props: { 'node.id': 100, 'audio.channel': 'FL' } },
      },
      {
        id: 102,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'input', props: { 'node.id': 100, 'audio.channel': 'FR' } },
      },
      // 1) NullMesh stream identified directly by node application.process.id
      {
        id: 200,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 1001,
            'node.name': 'electron-audio',
          },
        },
      },
      {
        id: 201,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 200, 'audio.channel': 'FL' } },
      },
      {
        id: 202,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 200, 'audio.channel': 'FR' } },
      },
      // 2) NullMesh stream identified via client.id -> client PID lookup
      {
        id: 210,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'client.id': 10,
            'node.name': 'Chromium',
          },
        },
      },
      {
        id: 211,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 210, 'audio.channel': 'FL' } },
      },
      // 3) NullMesh stream identified via application.name
      {
        id: 220,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.name': 'NullMesh Desktop',
          },
        },
      },
      {
        id: 221,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 220, 'audio.channel': 'FL' } },
      },
      // 4) External stereo browser stream (Firefox) -> FL/FR
      {
        id: 300,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'client.id': 11,
            'application.name': 'Firefox',
          },
        },
      },
      {
        id: 301,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 300, 'audio.channel': 'FL' } },
      },
      {
        id: 302,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 300, 'audio.channel': 'FR' } },
      },
      // 5) External mono stream -> both FL & FR
      {
        id: 310,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 4004,
            'application.name': 'RetroGame',
          },
        },
      },
      {
        id: 311,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 310, 'audio.channel': 'MONO' } },
      },
      // 6) External AUX0/AUX1 stream where AUX0 is already linked
      {
        id: 320,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 5005,
            'application.name': 'Wine64',
          },
        },
      },
      {
        id: 321,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 320, 'audio.channel': 'AUX0' } },
      },
      {
        id: 322,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 320, 'audio.channel': 'AUX1' } },
      },
      {
        id: 900,
        type: 'PipeWire:Interface:Link',
        info: { 'output-port-id': 321, 'input-port-id': 101 },
      },
    ];

    const plan = planPipeWireExclusionLinks(
      dump,
      captureSinkName,
      new Set([1001, 2002])
    );

    expect(plan.captureSinkFound).toBe(true);
    expect(plan.excludedNodes).toBe(3);
    expect(plan.includedNodes).toBe(3);
    expect(plan.linksToCreate).toEqual([
      { outputPortId: 301, inputPortId: 101 },
      { outputPortId: 302, inputPortId: 102 },
      { outputPortId: 311, inputPortId: 101 },
      { outputPortId: 311, inputPortId: 102 },
      { outputPortId: 322, inputPortId: 102 },
    ]);
  });

  it('returns captureSinkFound=false cleanly when the null sink is not present yet', () => {
    const plan = planPipeWireExclusionLinks([], 'nullmesh_cap_missing', new Set([1001]));
    expect(plan).toEqual({
      captureSinkFound: false,
      linksToCreate: [],
      excludedNodes: 0,
      includedNodes: 0,
    });
  });

  it('filters to a single target application via includeFilter and lists external apps cleanly', () => {
    const captureSinkName = 'nullmesh_cap_999';
    const dump = [
      {
        id: 100,
        type: 'PipeWire:Interface:Node',
        info: { props: { 'node.name': captureSinkName, 'media.class': 'Audio/Sink' } },
      },
      {
        id: 101,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'input', props: { 'node.id': 100, 'audio.channel': 'FL' } },
      },
      {
        id: 102,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'input', props: { 'node.id': 100, 'audio.channel': 'FR' } },
      },
      {
        id: 200,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 1001,
            'application.name': 'NullMesh',
          },
        },
      },
      {
        id: 201,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 200, 'audio.channel': 'FL' } },
      },
      {
        id: 300,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 4004,
            'application.name': 'Minecraft',
          },
        },
      },
      {
        id: 301,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 300, 'audio.channel': 'FL' } },
      },
      {
        id: 302,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 300, 'audio.channel': 'FR' } },
      },
      {
        id: 400,
        type: 'PipeWire:Interface:Node',
        info: {
          props: {
            'media.class': 'Stream/Output/Audio',
            'application.process.id': 5005,
            'application.name': 'Spotify',
          },
        },
      },
      {
        id: 401,
        type: 'PipeWire:Interface:Port',
        info: { direction: 'output', props: { 'node.id': 400, 'audio.channel': 'FL' } },
      },
    ];

    const apps = listPipeWireAudioApps(dump, new Set([1001]));
    expect(apps.map((a) => a.appName)).toEqual(['Minecraft', 'Spotify']);

    const byName = planPipeWireExclusionLinks(dump, captureSinkName, new Set([1001]), {
      appName: 'Minecraft 1.21',
    });
    expect(byName.includedNodes).toBe(1);
    expect(byName.excludedNodes).toBe(2);
    expect(byName.linksToCreate).toEqual([
      { outputPortId: 301, inputPortId: 101 },
      { outputPortId: 302, inputPortId: 102 },
    ]);

    const byPid = planPipeWireExclusionLinks(dump, captureSinkName, new Set([1001]), {
      pid: 5005,
    });
    expect(byPid.includedNodes).toBe(1);
    expect(byPid.linksToCreate).toEqual([
      { outputPortId: 401, inputPortId: 101 },
      { outputPortId: 401, inputPortId: 102 },
    ]);
  });
});
