/**
 * Which changed files the Diff panel's Hide test files hides: tests and their support (mocks, fixtures, snapshots),
 * told apart by path alone, as T3 Code's `isTestChangedFile` does. A lockfile or generated file never counts, even in a
 * test folder.
 */

const GENERATED_FILES = new Set([
  '.terraform.lock.hcl',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'composer.lock',
  'deno.lock',
  'flake.lock',
  'gemfile.lock',
  'go.sum',
  'go.work.sum',
  'gradle.lockfile',
  'mix.lock',
  'module.bazel.lock',
  'npm-shrinkwrap.json',
  'package-lock.json',
  'package.resolved',
  'packages.lock.json',
  'pdm.lock',
  'pipfile.lock',
  'pixi.lock',
  'pnpm-lock.yaml',
  'podfile.lock',
  'poetry.lock',
  'pubspec.lock',
  'uv.lock',
  'yarn.lock',
]);
const GENERATED_NAME =
  /(^zz_generated\.|\.generated\.|\.gen\.|\.(g|freezed)\.dart$|\.designer\.cs$|\.g(\.i)?\.cs$|\.pb\.(gw\.)?go$|\.(pb|grpc)\.swift$|\.pb(grpc|enum|json|server)?\.dart$|_pb2(_grpc)?\.pyi?$|_pb\.(js|ts|d\.ts)$|\.pb\.(cc|h)$|\.min\.(js|css)$|\.([cm]?js|jsx|d\.[cm]?ts|css)\.map$)/i;
const GENERATED_DIRS = new Set(['__generated__', '_generated', 'generated']);

const MOCK_NAME = /(\.snap$|\.(mocks?|fixtures?|stubs?|fakes?)\.[^.]+$)/i;
// Case-sensitive after the prefix: `MockClock.ts` is a mock, `Mockup.ts` is not.
const MOCK_PREFIX = /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/;
const MOCK_DIRS = new Set([
  '__fixtures__',
  '__mocks__',
  '__snapshots__',
  'fakes',
  'fixture',
  'fixtures',
  'mock',
  'mocks',
  'stubs',
  'testdata',
]);

const TEST_NAME =
  /(\.(test|spec|e2e|eval|stories)\.[^.]+$|\.(test|spec)-d\.[cm]?[jt]sx?$|\.cy\.[cm]?[jt]sx?$|_(tests?|spec)\.[^.]+$|^test_.+\.py$|^tests\.py$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$)/i;
// Case-sensitive: `FooTest.java` is a test class, `Latest.java` is not.
const CLASS_TEST_NAME = /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$/;
const STANDALONE_JS_TEST = /^(test|spec)\.([cm]?[jt]s|[jt]sx)$/i;
const TEST_DIRS = new Set(['__tests__', '__test__', 'cypress', 'e2e', 'evals', 'spec', 'specs', 'test', 'tests']);

/** Paths come from git, where `/` is the only separator. */
export function isTestFile(path: string): boolean {
  const segments = path.split('/');
  const name = segments.pop() ?? '';
  const dirs = segments.map((segment) => segment.toLowerCase());
  const inDir = (set: ReadonlySet<string>) => dirs.some((dir) => set.has(dir));
  if (GENERATED_FILES.has(name.toLowerCase()) || GENERATED_NAME.test(name) || inDir(GENERATED_DIRS)) return false;
  if (MOCK_NAME.test(name) || MOCK_PREFIX.test(name) || inDir(MOCK_DIRS)) return true;
  return TEST_NAME.test(name) || CLASS_TEST_NAME.test(name) || STANDALONE_JS_TEST.test(name) || inDir(TEST_DIRS);
}
