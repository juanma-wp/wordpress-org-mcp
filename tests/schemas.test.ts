import { parseToolArgs, TOOL_SCHEMAS, toolInputJsonSchema } from '../src/schemas';

describe('tool input schemas', () => {
  it('publishes strict JSON Schema for every tool', () => {
    for (const [name, schema] of Object.entries(TOOL_SCHEMAS)) {
      const json = toolInputJsonSchema(schema);
      expect(json.type).toBe('object');
      expect(json.additionalProperties).toBe(false);
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it('accepts valid arguments', () => {
    expect(parseToolArgs('get_plugin_info', { slug: 'hello-dolly' })).toEqual({ slug: 'hello-dolly' });
    expect(parseToolArgs('search_plugins', { query: 'form', limit: 5 }).limit).toBe(5);
  });

  it.each([
    ['get_plugin_info', {}],
    ['get_plugin_info', { slug: '../etc' }],
    ['get_plugin_info', { slug: 'hello-dolly', extra: true }],
    ['download_plugin', { slug: 'hello-dolly', version: '../../x' }],
    ['read_plugin_file', { slug: 'hello-dolly' }],
    ['compare_plugins', { wp_org_slug: 'hello-dolly' }],
    ['search_plugin_code', { slug: 'hello-dolly', pattern: '' }],
    ['search_plugins', { query: 'x', unexpected: 1 }],
  ])('rejects invalid %s arguments %j', (tool, args) => {
    expect(() => parseToolArgs(tool as keyof typeof TOOL_SCHEMAS, args)).toThrow();
  });
});
