const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, validateOptions } = require('./cliArgs');
const CODEC_PROFILES = require('./videoCodecs');
const { ffmpegHasEncoder } = require('./videoSupport');

const execFileAsync = promisify(execFile);
const testPackagePath = process.env.TEST_PKG_PATH
  ? path.resolve(process.env.TEST_PKG_PATH)
  : null;

async function getCodecSkipReason(codecKey) {
  const profile = CODEC_PROFILES[codecKey];
  if (!ffmpegHasEncoder(profile.encoder)) {
    return `FFmpeg encoder ${profile.encoder} is unavailable`;
  }

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        ...profile.ffmpegInput(),
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x256:r=1:d=1',
        ...profile.ffmpegOutput(),
        '-frames:v',
        '1',
        '-f',
        'null',
        '-'
      ],
      { timeout: 15000 }
    );
    return false;
  } catch (error) {
    const reason = (error.stderr?.trim() || error.message)
      .replace(/\\n/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 240);
    return `${codecKey} encoding is unavailable: ${reason}`;
  }
}

test('Rejects an unsupported codec', async () => {
  const options = parseArgs(['--codec', 'invalidCodec']);

  assert.throws(() => validateOptions(options), /--codec принимает/);
});

test(
  'Renders a package with supported codec settings',
  { skip: testPackagePath ? false : 'Set TEST_PKG_PATH to a real .pkg file to run render tests' },
  async (t) => {
    const temporaryDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'we-linux-to-mp4-tests-')
    );

    try {
      const packageStats = await fs.stat(testPackagePath);
      assert.ok(packageStats.isFile(), 'TEST_PKG_PATH must point to a file');
      assert.equal(path.extname(testPackagePath).toLowerCase(), '.pkg');

      const renderPackagePath = path.join(temporaryDirectory, 'scene.pkg');
      await fs.copyFile(testPackagePath, renderPackagePath);
      await fs.writeFile(
        path.join(temporaryDirectory, 'project.json'),
        JSON.stringify({ type: 'scene', title: 'Test scene', file: 'scene.json' })
      );

      const codecs = [
        { name: 'default', key: 'default' },
        {
          name: 'nvidia',
          key: 'nvidia',
          skip: await getCodecSkipReason('nvidia')
        },
        {
          name: 'amd',
          key: 'amd',
          skip: await getCodecSkipReason('amd')
        }
      ];
      for (const codec of codecs) {
        await t.test(
          `renders with ${codec.name} codec`,
          { skip: codec.skip },
          async () => {
            const outputPath = path.join(temporaryDirectory, `${codec.key}.mp4`);

            const { stdout, stderr } = await execFileAsync(
              process.execPath,
              [
                path.join(__dirname, 'index.js'),
                '--input',
                renderPackagePath,
                '--skip-readme',
                '--render',
                '--duration',
                '1',
                '--fps',
                '15',
                '--backend',
                'xvfb',
                '--resolution',
                '1280x720',
                '--codec',
                codec.key,
                '--out',
                outputPath
              ],
              { timeout: 180000 }
            );

            let output;
            try {
              output = await fs.readFile(outputPath);
            } catch (error) {
              if (error.code !== 'ENOENT') {
                throw error;
              }
              assert.fail(
                `Render process exited without creating the output file.\nstdout:\n${stdout}\nstderr:\n${stderr}`
              );
            }

            assert.ok(output.length > 1000, 'Rendered video should not be empty');
            assert.equal(output.subarray(4, 8).toString(), 'ftyp', 'Output should be an MP4');
          }
        );
      }
    } finally {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
);
