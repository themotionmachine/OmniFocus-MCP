import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createOmniFocusServer, deepStrict } from '../buildServer.js';
import { schema as querySchema } from '../tools/definitions/queryOmnifocus.js';

/**
 * Prompts are prose that tells a model which tools to call. Nothing type-checks
 * that, so these tests check it against the registered tools.
 */
const EXPECTED = ['daily_review', 'weekly_planning'];

/** Sample values, so optional branches are rendered too. */
const SAMPLES: Record<string, Record<string, string>> = {
  daily_review: { focusProject: 'Launch "v2"', includeCompleted: 'true' },
  weekly_planning: { daysAhead: '10' },
};

async function connectedClient() {
  const { server } = createOmniFocusServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return client;
}

async function render(client: Client, name: string, args: Record<string, string>) {
  const result = await client.getPrompt({ name, arguments: args });
  return (result.messages[0].content as { text: string }).text;
}

describe('prompts', () => {
  it('are registered', async () => {
    const client = await connectedClient();
    const { prompts } = await client.listPrompts();
    expect(prompts.map(p => p.name).sort()).toEqual([...EXPECTED].sort());
  });

  it.each(EXPECTED)('%s renders with no arguments set and with all of them', async name => {
    const client = await connectedClient();
    expect(await render(client, name, {})).not.toContain('undefined');
    expect(await render(client, name, SAMPLES[name])).not.toContain('undefined');
  });

  it.each(EXPECTED)('%s can be fetched without an arguments field', async name => {
    const client = await connectedClient();
    const result = await client.getPrompt({ name });
    expect(result.messages).toHaveLength(1);
  });

  it.each(EXPECTED)('%s only names tools that exist', async name => {
    const client = await connectedClient();
    const tools = new Set((await client.listTools()).tools.map(t => t.name));
    const text = await render(client, name, SAMPLES[name]);
    const mentioned = text.match(/\b(add|batch|create|delete|dump|edit|get|list|query|remove)_[a-z_]+\b/g) ?? [];
    expect(mentioned.length).toBeGreaterThan(0);
    for (const tool of mentioned) expect(tools, `${name} names ${tool}`).toContain(tool);
  });

  it.each(EXPECTED)('%s embeds only valid query_omnifocus calls', async name => {
    const client = await connectedClient();
    const text = await render(client, name, SAMPLES[name]);
    for (const [, json] of text.matchAll(/`query_omnifocus (\{.*?\})`/g)) {
      expect(() => deepStrict(querySchema).parse(JSON.parse(json)), json).not.toThrow();
    }
  });

  it('weekly_planning falls back to 7 days on a bad value', async () => {
    const client = await connectedClient();
    expect(await render(client, 'weekly_planning', { daysAhead: 'soon' })).toContain('next 7 days');
  });
});
