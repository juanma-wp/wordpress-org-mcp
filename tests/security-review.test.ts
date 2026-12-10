import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { formatSecurityReport, matchRules, reviewChanges, scanPlugin } from '../src/security-review';

const ids = (line: string) => matchRules(line).map((r) => r.id);

describe('security-review', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-mcp-security-'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  async function writePlugin(name: string, files: Record<string, string>): Promise<string> {
    const root = path.join(tmp, name);
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    }
    return root;
  }

  describe('matchRules', () => {
    it('should flag risky PHP calls', () => {
      expect(ids('eval( $code );')).toContain('code-exec');
      expect(ids('$data = unserialize( $raw );')).toContain('unserialize');
      expect(ids("$wpdb->query( \"DELETE FROM t WHERE id = $id\" );")).toContain('sql-unprepared');
      expect(ids("'permission_callback' => '__return_true',")).toContain('rest-public');
      expect(ids("add_action( 'wp_ajax_nopriv_save', 'save' );")).toContain('ajax-nopriv');
      expect(ids("echo $_GET['q'];")).toContain('output-input');
      expect(ids('wp_set_auth_cookie( $user_id );')).toContain('auth-change');
    });

    it('should not flag prepared queries or methods with risky names', () => {
      expect(ids('$wpdb->query( $wpdb->prepare( "SELECT 1 WHERE id = %d", $id ) );')).not.toContain('sql-unprepared');
      expect(ids('$this->system( $x );')).not.toContain('code-exec');
      expect(ids('Foo::eval( $x );')).not.toContain('code-exec');
      expect(ids('$copy( $x );')).not.toContain('file-write');
    });

    it('should recognise protections', () => {
      expect(ids("check_ajax_referer( 'save', 'nonce' );")).toContain('nonce');
      expect(ids("if ( ! current_user_can( 'manage_options' ) ) {")).toContain('capability');
      expect(ids('$id = absint( $_POST[\'id\'] );')).toEqual(expect.arrayContaining(['sanitize', 'user-input']));
    });

    it('should ignore comment lines', () => {
      expect(ids('// eval( $code );')).toEqual([]);
      expect(ids(' * unserialize( $raw )')).toEqual([]);
      expect(ids('# system( $cmd );')).toEqual([]);
    });
  });

  describe('scanPlugin', () => {
    it('should scan PHP files only and skip ignored directories', async () => {
      const root = await writePlugin('scan', {
        'plugin.php': "<?php\nadd_action( 'wp_ajax_nopriv_go', 'go' );\ncheck_ajax_referer( 'go' );\n",
        'assets/app.js': 'eval( code );\n',
        'node_modules/dep/index.php': '<?php eval( $x );\n'
      });

      const report = await scanPlugin(root);

      expect(report.mode).toBe('full');
      expect(report.filesScanned).toBe(1);
      expect(report.findings.map((f) => [f.rule, f.file, f.line, f.change])).toEqual([
        ['ajax-nopriv', 'plugin.php', 2, 'present'],
        ['nonce', 'plugin.php', 3, 'present']
      ]);
    });
  });

  describe('reviewChanges', () => {
    it('should report removed protections and added risky code with their line numbers', async () => {
      const from = await writePlugin('from', {
        'ajax.php': "<?php\nfunction save() {\n  check_ajax_referer( 'save' );\n  update_data();\n}\n"
      });
      const to = await writePlugin('to', {
        'ajax.php': "<?php\nfunction save() {\n  update_data();\n  $x = unserialize( $_POST['x'] );\n}\n"
      });

      const report = await reviewChanges(from, to);

      expect(report.filesScanned).toBe(1);
      expect(report.addedLines).toBe(1);
      expect(report.removedLines).toBe(1);
      expect(report.findings).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: 'nonce', change: 'removed', file: 'ajax.php', line: 3 }),
        expect.objectContaining({ rule: 'unserialize', change: 'added', file: 'ajax.php', line: 4 }),
        expect.objectContaining({ rule: 'user-input', change: 'added', file: 'ajax.php', line: 4 })
      ]));
    });

    it('should ignore calls that were only moved or whose surrounding line changed', async () => {
      const from = await writePlugin('from', {
        'a.php': "<?php\ncheck_admin_referer( 'x' );\nfoo();\necho '<label for=\"a\">' . esc_html( $label );\n"
      });
      const to = await writePlugin('to', {
        'a.php': "<?php\nfoo();\ncheck_admin_referer( 'x' );\necho '<label for=\"b\">' . esc_html( $label );\n"
      });

      const report = await reviewChanges(from, to);

      expect(report.findings).toEqual([]);
    });

    it('should still report a protection whose arguments changed', async () => {
      const from = await writePlugin('from', { 'a.php': "<?php\nif ( current_user_can( 'manage_options' ) ) {}\n" });
      const to = await writePlugin('to', { 'a.php': "<?php\nif ( current_user_can( 'read' ) ) {}\n" });

      const report = await reviewChanges(from, to);

      expect(report.findings.map((f) => [f.rule, f.change])).toEqual([
        ['capability', 'added'],
        ['capability', 'removed']
      ]);
    });

    it('should treat new and deleted files as fully added or removed', async () => {
      const from = await writePlugin('from', { 'old.php': "<?php\nwp_verify_nonce( $n, 'a' );\n" });
      const to = await writePlugin('to', { 'new.php': "<?php\neval( $code );\n" });

      const report = await reviewChanges(from, to);

      expect(report.findings.map((f) => [f.file, f.rule, f.change])).toEqual([
        ['new.php', 'code-exec', 'added'],
        ['old.php', 'nonce', 'removed']
      ]);
    });

    it('should skip unchanged files', async () => {
      const from = await writePlugin('from', { 'a.php': '<?php eval( $x );\n' });
      const to = await writePlugin('to', { 'a.php': '<?php eval( $x );\n' });

      const report = await reviewChanges(from, to);

      expect(report.filesScanned).toBe(0);
      expect(report.findings).toEqual([]);
    });
  });

  describe('formatSecurityReport', () => {
    it('should list removed protections before added risky code', async () => {
      const from = await writePlugin('from', { 'a.php': "<?php\ncheck_ajax_referer( 'a' );\n" });
      const to = await writePlugin('to', { 'a.php': "<?php\neval( $x );\n" });

      const text = formatSecurityReport(await reviewChanges(from, to), 'Security review of demo 1.0 → 1.1');

      expect(text).toContain('Security review of demo 1.0 → 1.1');
      expect(text).toContain('not confirmed vulnerabilities');
      expect(text.indexOf('## Protections removed')).toBeLessThan(text.indexOf('## High-risk code added'));
      expect(text).toContain("- a.php:2 [Nonce check] check_ajax_referer( 'a' );");
      expect(text).toContain('+ a.php:2 [Code execution] eval( $x );');
    });

    it('should summarise findings beyond the per-section limit', async () => {
      const lines = Array.from({ length: 5 }, (_, i) => `eval( $x${i} );`).join('\n');
      const root = await writePlugin('many', { 'a.php': `<?php\n${lines}\n` });

      const text = formatSecurityReport(await scanPlugin(root), 'Security review of many 1.0', 2);

      expect(text).toContain('## High-risk code (5)');
      expect(text).toContain('… and 3 more (Code execution: 3)');
    });
  });
});
