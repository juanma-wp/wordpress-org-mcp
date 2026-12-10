import { assertValidSlug, resolveWithin } from '../src/validation';
import * as path from 'path';

describe('validation', () => {
  describe('assertValidSlug', () => {
    it.each(['hello-dolly', 'jwt-authentication-for-wp-rest-api', 'wp_plugin2'])('should accept %p', (slug) => {
      expect(() => assertValidSlug(slug)).not.toThrow();
    });

    it.each(['../x', 'a/b', 'a\\b', '.', '', 'Hello', undefined])('should reject %p', (slug) => {
      expect(() => assertValidSlug(slug)).toThrow('Invalid plugin slug');
    });
  });

  describe('resolveWithin', () => {
    const base = path.resolve('/tmp/base');

    it('should resolve paths inside the base directory', () => {
      expect(resolveWithin(base, 'a/b.php')).toBe(path.join(base, 'a', 'b.php'));
    });

    it.each(['../outside', 'a/../../outside', '/etc/passwd'])('should reject %p', (rel) => {
      expect(resolveWithin(base, rel)).toBeNull();
    });

    it('should not treat sibling directories with the same prefix as inside', () => {
      expect(resolveWithin(base, '../base-evil/x')).toBeNull();
    });
  });
});
