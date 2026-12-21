import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyDetached } from './openpgp';
import { unzip } from './unzip';

/**
 * The AWS CLI team's signing key, as AWS's install guide and its `install.sh` print it
 * (docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html). AWS publishes no checksum for the Linux zip,
 * only this signature.
 */
const AWS_CLI_KEY = `-----BEGIN PGP PUBLIC KEY BLOCK-----

mQINBF2Cr7UBEADJZHcgusOJl7ENSyumXh85z0TRV0xJorM2B/JL0kHOyigQluUG
ZMLhENaG0bYatdrKP+3H91lvK050pXwnO/R7fB/FSTouki4ciIx5OuLlnJZIxSzx
PqGl0mkxImLNbGWoi6Lto0LYxqHN2iQtzlwTVmq9733zd3XfcXrZ3+LblHAgEt5G
TfNxEKJ8soPLyWmwDH6HWCnjZ/aIQRBTIQ05uVeEoYxSh6wOai7ss/KveoSNBbYz
gbdzoqI2Y8cgH2nbfgp3DSasaLZEdCSsIsK1u05CinE7k2qZ7KgKAUIcT/cR/grk
C6VwsnDU0OUCideXcQ8WeHutqvgZH1JgKDbznoIzeQHJD238GEu+eKhRHcz8/jeG
94zkcgJOz3KbZGYMiTh277Fvj9zzvZsbMBCedV1BTg3TqgvdX4bdkhf5cH+7NtWO
lrFj6UwAsGukBTAOxC0l/dnSmZhJ7Z1KmEWilro/gOrjtOxqRQutlIqG22TaqoPG
fYVN+en3Zwbt97kcgZDwqbuykNt64oZWc4XKCa3mprEGC3IbJTBFqglXmZ7l9ywG
EEUJYOlb2XrSuPWml39beWdKM8kzr1OjnlOm6+lpTRCBfo0wa9F8YZRhHPAkwKkX
XDeOGpWRj4ohOx0d2GWkyV5xyN14p2tQOCdOODmz80yUTgRpPVQUtOEhXQARAQAB
tCFBV1MgQ0xJIFRlYW0gPGF3cy1jbGlAYW1hem9uLmNvbT6JAlQEEwEIAD4CGwMF
CwkIBwIGFQoJCAsCBBYCAwECHgECF4AWIQT7Xbd/1cEYuAURraimMQrMRnJHXAUC
akV0ygUJDqP4lQAKCRCmMQrMRnJHXFHjD/9eyZLYcKuQOlLvtqSDtUBiEZf6ZZjM
i3ygYH8rJNtuToUH+HvSpe819urJCquXhDrlK6N+aqW0hCLtNABJG/vsafIgvIYJ
hSGgpgtNnQyMV1jViRWqPjbouw8OkYKBThUfT1i2Y+wn58ifs6ODBCmTexWtXspA
Si+Gt49xDOW0APmbOPnI+a4HJW6tVEo6MWS0WjzpiBayR3d1A4pt4YrPfSdDgpLo
h2SLQqlRqvvVZJaWBjhkErNFpfsBA06sDcPEOb0G8LBUbR4WOcdvhe5LubJbZuxC
AG9kNPCVeQP1ixwjgjXKysaxeQ6rv0VzIQgRp6tLVLWhy6AKDNvLjFSsmXZ1Wl08
Y/RlOHXlzLuQMRE6sR1wOdRxc9TsrNWTGiBK65cvSWOy03JeBkQQ8pesqltiyxI9
U21kkgiXtTSKNGfKK8pO27D81YANhRqPK7iTp6kuFiY2WtOg90KTMNlIT+Ff85Y2
b1rHj6Z0SrCkJujhWk3IBPic/wJgz01LEc/OAdUPlby90RJZcIBhSlWhT7mXnXIO
c0HWlNQrns2s3CTyYwZSiSlYe9ApeLwhjDo8NhbFuCAy61l6O5UsR4AfZxx/rGKv
2wFb1/RN/P4gNe6vmxZAPjR0AQcwD3tc2McimOLr/22kmPz8IH3I0X7WoSFr0Biz
E91G7bb0hOb/cA==
=knv7
-----END PGP PUBLIC KEY BLOCK-----`;
export const AWS_CLI_FINGERPRINT = 'FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C';

/** AWS's name for the CPU in its Linux zip; null where AWS builds none. */
export const awsCpu = (arch: string) => (arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null);

/** The zip AWS's install guide downloads for this CPU. */
export const awsZipUrl = (cpu: string) => `https://awscli.amazonaws.com/awscli-exe-linux-${cpu}.zip`;

/**
 * Installs AWS CLI v2 for the user, as AWS's guide does: its zip, checked against AWS's signature, then the zip's own
 * `aws/install` into `~/.local/aws-cli` with its links in `binDir`. `run` starts that installer.
 */
export async function installAwsCli(options: {
  arch: string;
  home: string;
  binDir: string;
  download: (url: string) => Promise<Buffer>;
  run: (file: string, args: string[]) => Promise<void>;
  onOutput: (text: string) => void;
  /** Tests sign with a key of their own. */
  key?: { armored: string; fingerprint: string };
}): Promise<void> {
  const cpu = awsCpu(options.arch);
  if (cpu === null) throw new Error('AWS builds no AWS CLI for this CPU');
  const url = awsZipUrl(cpu);
  options.onOutput(`Downloading ${url}\n`);
  const [zip, signature] = await Promise.all([options.download(url), options.download(`${url}.sig`)]);
  const key = options.key ?? { armored: AWS_CLI_KEY, fingerprint: AWS_CLI_FINGERPRINT };
  verifyDetached(zip, signature, key.armored, key.fingerprint);
  options.onOutput("Signature matches the AWS CLI team's key\n");
  const work = await mkdtemp(path.join(os.tmpdir(), 'ops-console-aws-'));
  try {
    await unzip(zip, work);
    await options.run(path.join(work, 'aws', 'install'), [
      '-i',
      path.posix.join(options.home, '.local', 'aws-cli'),
      '-b',
      options.binDir,
      // Picks up a copy an earlier, unfinished install left; a first install is the same with it.
      '--update',
    ]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
