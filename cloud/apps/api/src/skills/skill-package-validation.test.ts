import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  parseCloudSkillTarHeader,
  parseCloudSkillBundleManifest,
  parseCloudSkillPackageManifest,
  validateCloudSkillPackage,
  type CloudSkillPackageFile,
  type CloudSkillPackageManifest,
  type CloudSkillBundleManifest
} from './skill-package-validation.js'

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function refreshChecksum(header: Buffer): void {
  header.fill(0x20, 148, 156)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
}

function tarHeader(path: string, size: number, executable: boolean): Buffer {
  const header = Buffer.alloc(512)
  header.write(path, 0, 100, 'utf8')
  header.write(`${(executable ? 0o755 : 0o644).toString(8).padStart(7, '0')}\0`, 100, 8)
  header.write('0000000\0', 108, 8)
  header.write('0000000\0', 116, 8)
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12)
  header.write('00000000000\0', 136, 12)
  header.fill(0x20, 148, 156)
  header[156] = '0'.charCodeAt(0)
  header.write('ustar', 257, 5)
  header.write('00', 263, 2)
  refreshChecksum(header)
  return header
}

function tarEntry(path: string, bytes: Buffer, executable = false): Buffer {
  const padding = (512 - (bytes.length % 512)) % 512
  return Buffer.concat([tarHeader(path, bytes.length, executable), bytes, Buffer.alloc(padding)])
}

function packageFixture(markdown = '---\nname: test-skill\ndescription: Test\n---\n\n# Test\n') {
  const skillBytes = Buffer.from(markdown)
  const file: CloudSkillPackageFile = {
    path: 'SKILL.md',
    size: skillBytes.length,
    executable: false,
    classification: 'text',
    sha256: sha256(skillBytes),
    identitySha256: sha256(skillBytes)
  }
  const packageDigest = sha256(
    Buffer.from(
      JSON.stringify([
        {
          path: file.path,
          executable: file.executable,
          classification: file.classification,
          identitySha256: file.identitySha256
        }
      ])
    )
  )
  const manifest: CloudSkillPackageManifest = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    name: 'test-skill',
    description: 'Test',
    createdAt: '2026-08-11T12:00:00.000Z',
    files: [file],
    packageDigest
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest))
  const tar = Buffer.concat([
    tarEntry('manifest.json', manifestBytes),
    tarEntry('skill/SKILL.md', skillBytes),
    Buffer.alloc(1024)
  ])
  return { archive: gzipSync(tar), manifest, tar }
}

function bundleFixture() {
  const makeSkill = (name: string) => {
    const bytes = Buffer.from(`---\nname: ${name}\ndescription: Test\n---\n\n# Test\n`)
    const file: CloudSkillPackageFile = {
      path: 'SKILL.md',
      size: bytes.length,
      executable: false,
      classification: 'text',
      sha256: sha256(bytes),
      identitySha256: sha256(bytes)
    }
    const digest = sha256(
      Buffer.from(
        JSON.stringify([
          {
            path: file.path,
            executable: file.executable,
            classification: file.classification,
            identitySha256: file.identitySha256
          }
        ])
      )
    )
    return { id: name, name, description: 'Test', digest, files: [file], bytes }
  }
  const sources = [makeSkill('alpha-skill'), makeSkill('beta-skill')]
  const skills = sources.map(({ bytes: _bytes, ...skill }) => skill)
  const bundleDigest = sha256(
    Buffer.from(
      JSON.stringify(skills.map((skill) => ({ id: skill.id, name: skill.name, digest: skill.digest })))
    )
  )
  const manifest: CloudSkillBundleManifest = {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    bundleName: 'team-skills',
    description: 'Team skills',
    createdAt: '2026-08-11T12:00:00.000Z',
    skills,
    bundleDigest
  }
  const plugin = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: manifest.bundleName,
    version: manifest.versionId,
    description: manifest.description
  }
  const tar = Buffer.concat([
    tarEntry('plugin.json', Buffer.from(JSON.stringify(plugin))),
    tarEntry('dev.orca.skill-sharing/manifest.json', Buffer.from(JSON.stringify(manifest))),
    ...sources.map((skill) => tarEntry(`skills/${skill.name}/SKILL.md`, skill.bytes)),
    Buffer.alloc(1024)
  ])
  return { archive: gzipSync(tar), manifest }
}

async function validate(archive: Buffer, maximumCompressedBytes = 40 * 1024 * 1024) {
  return validateCloudSkillPackage({ source: Readable.from(archive), maximumCompressedBytes })
}

describe('cloud skill package validation', () => {
  it('streams and validates a canonical package envelope', async () => {
    const fixture = packageFixture()

    const result = await validate(fixture.archive)

    expect(result.manifest).toEqual(fixture.manifest)
    expect(result.archiveSha256).toBe(sha256(fixture.archive))
    expect(result.extractedBytes).toBe(fixture.manifest.files[0]!.size)
  })

  it('validates an Agent Plugins skills-only bundle envelope', async () => {
    const fixture = bundleFixture()

    const result = await validate(fixture.archive)

    expect(result.manifest).toEqual(fixture.manifest)
    expect(result.extractedBytes).toBe(
      fixture.manifest.skills.reduce(
        (total, skill) => total + skill.files.reduce((sum, file) => sum + file.size, 0),
        0
      )
    )
    expect(parseCloudSkillBundleManifest(fixture.manifest)).toEqual(fixture.manifest)
  })

  it('rejects package identity and portable-path violations', () => {
    const { manifest } = packageFixture()
    expect(() =>
      parseCloudSkillPackageManifest({
        ...manifest,
        files: [{ ...manifest.files[0], path: '../SKILL.md' }]
      })
    ).toThrow('skill_package_path_invalid')
    expect(() =>
      parseCloudSkillPackageManifest({ ...manifest, packageDigest: 'f'.repeat(64) })
    ).toThrow('skill_package_digest_mismatch')
    expect(() =>
      parseCloudSkillPackageManifest({
        ...manifest,
        files: [{ ...manifest.files[0], path: `${'nested/'.repeat(16)}SKILL.md` }]
      })
    ).toThrow('skill_package_path_invalid')
  })

  it.each(['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9'])(
    'rejects the Windows device skill name %s',
    (name) => {
      const packageValue = packageFixture().manifest
      expect(() => parseCloudSkillPackageManifest({ ...packageValue, name })).toThrow(
        'skill_package_manifest_invalid'
      )

      const bundleValue = bundleFixture().manifest
      expect(() =>
        parseCloudSkillBundleManifest({
          ...bundleValue,
          skills: [{ ...bundleValue.skills[0], name }, ...bundleValue.skills.slice(1)]
        })
      ).toThrow('skill_package_manifest_invalid')
    }
  )

  it('requires strict manifest and file schemas with ISO timestamps', () => {
    const { manifest } = packageFixture()
    expect(() => parseCloudSkillPackageManifest({ ...manifest, unexpected: true })).toThrow(
      'skill_package_manifest_invalid'
    )
    expect(() =>
      parseCloudSkillPackageManifest({
        ...manifest,
        files: [{ ...manifest.files[0], unexpected: true }]
      })
    ).toThrow('skill_package_manifest_invalid')
    expect(() =>
      parseCloudSkillPackageManifest({ ...manifest, createdAt: 'August 11, 2026' })
    ).toThrow('skill_package_manifest_invalid')
  })

  it('rejects invalid compression, malformed tar, and compressed overflow', async () => {
    const fixture = packageFixture()
    await expect(validate(Buffer.from('not gzip'))).rejects.toThrow(
      'skill_package_archive_invalid'
    )
    await expect(validate(gzipSync(Buffer.alloc(512, 1)))).rejects.toThrow(
      'skill_package_tar_number_invalid'
    )
    await expect(validate(fixture.archive, fixture.archive.length - 1)).rejects.toThrow(
      'skill_package_compressed_size_limit'
    )
  })

  it('rejects oversized manifest and expanded-resource envelopes', async () => {
    const oversizedManifest = gzipSync(
      Buffer.concat([
        tarEntry('manifest.json', Buffer.alloc(1024 * 1024 + 1)),
        Buffer.alloc(1024)
      ])
    )
    await expect(validate(oversizedManifest)).rejects.toThrow(
      'skill_package_manifest_envelope_invalid'
    )

    const fixture = packageFixture()
    const expandedBomb = gzipSync(
      Buffer.concat([fixture.tar, Buffer.alloc(40 * 1024 * 1024)])
    )
    await expect(validate(expandedBomb)).rejects.toThrow('skill_package_expanded_size_limit')
  })

  it.each(['1', '2', '3', '4', '5', '6', '7', 'x', 'g', 'L', 'K', 's'])(
    'rejects non-regular tar entry type %s',
    async (type) => {
      const fixture = packageFixture()
      const tar = Buffer.from(fixture.tar)
      tar[156] = type.charCodeAt(0)
      refreshChecksum(tar.subarray(0, 512))
      await expect(validate(gzipSync(tar))).rejects.toThrow('skill_package_tar_entry_type')
    }
  )

  it('requires the deterministic ustar dialect', async () => {
    const fixture = packageFixture()
    const tar = Buffer.from(fixture.tar)
    tar.fill(0, 257, 265)
    refreshChecksum(tar.subarray(0, 512))
    await expect(validate(gzipSync(tar))).rejects.toThrow('skill_package_tar_format_invalid')
  })

  it('fuzzes bounded tar headers without non-Error failures', () => {
    let state = 0x51a7e
    const randomByte = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0
      return state & 0xff
    }
    for (let sample = 0; sample < 5_000; sample += 1) {
      const header = Buffer.allocUnsafe(512)
      for (let index = 0; index < header.length; index += 1) header[index] = randomByte()
      refreshChecksum(header)
      try {
        parseCloudSkillTarHeader(header)
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
      }
    }
  })

  it('rejects a skill name that disagrees with the manifest', async () => {
    const fixture = packageFixture(
      '---\nname: another-skill\ndescription: Test\n---\n\n# Test\n'
    )
    fixture.manifest.name = 'test-skill'

    await expect(
      validate(fixture.archive)
    ).rejects.toThrow('skill_package_skill_name_mismatch')
  })
})
