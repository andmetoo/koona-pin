import { describe, expect, it } from "vitest";
import type { ArchiveEntry } from "../types";
import { archiveComputer, bucketSettings, byteSize, canSave, canTest, emptyBucket, isPlainHttp, passphraseProblem, testedWith, type BucketValues } from "./archives";

const filled = (more: Partial<BucketValues> = {}): BucketValues => ({
  ...emptyBucket(),
  endpoint: "https://s3.example.com",
  bucket: "koona-backups",
  keyId: "AKIAEXAMPLE",
  secret: "not-a-real-secret",
  ...more,
});

describe("the bucket form (NP-155)", () => {
  it("starts with the default prefix, path-style addressing and the region auto", () => {
    expect(emptyBucket()).toMatchObject({ prefix: "koona-pin/", pathStyle: true, region: "auto", plainHttpOk: false });
  });
  it("sends trimmed settings: https for an address without a scheme, a prefix ending in /, consent only for http", () => {
    expect(bucketSettings(filled({ endpoint: " s3.example.com/ ", prefix: "/backups", bucket: " b ", keyId: " k ", region: " " }))).toEqual({
      endpoint: "https://s3.example.com",
      region: "auto",
      bucket: "b",
      prefix: "backups/",
      path_style: true,
      key_id: "k",
      plain_http_ok: false,
    });
    expect(bucketSettings(filled({ prefix: "" })).prefix).toBe("");
    expect(bucketSettings(filled({ plainHttpOk: true })).plain_http_ok).toBe(false);
    expect(bucketSettings(filled({ endpoint: "http://192.168.1.20:9000", plainHttpOk: true })).plain_http_ok).toBe(true);
  });
  it("warns about plain http", () => {
    expect(isPlainHttp("http://nas.local:9000")).toBe(true);
    expect(isPlainHttp(" HTTP://nas.local")).toBe(true);
    expect(isPlainHttp("https://s3.example.com")).toBe(false);
  });
  it("tests only with every field the connection needs, and http agreed to", () => {
    expect(canTest(filled())).toBe(true);
    expect(canTest(filled({ secret: "" }))).toBe(false);
    expect(canTest(filled({ bucket: " " }))).toBe(false);
    expect(canTest(filled({ endpoint: "http://nas.local:9000" }))).toBe(false);
    expect(canTest(filled({ endpoint: "http://nas.local:9000", plainHttpOk: true }))).toBe(true);
  });
  it("asks a new passphrase twice and long enough, the existing key's once", () => {
    const base = { encrypt: true, keyExists: false, passphrase: "", again: "" };
    expect(passphraseProblem({ ...base, encrypt: false })).toBeNull();
    expect(passphraseProblem(base)).toBe("empty");
    expect(passphraseProblem({ ...base, passphrase: "short" })).toBe("short");
    expect(passphraseProblem({ ...base, passphrase: "long enough", again: "long enougg" })).toBe("mismatch");
    expect(passphraseProblem({ ...base, passphrase: "long enough", again: "long enough" })).toBeNull();
    expect(passphraseProblem({ ...base, keyExists: true, passphrase: "x" })).toBeNull();
  });
  it("saves only after a test passed with the values as they are now", () => {
    const values = filled();
    const pass = { encrypt: false, keyExists: false, passphrase: "", again: "" };
    expect(canSave(values, null, pass)).toBe(false);
    const tested = testedWith(values);
    expect(canSave(values, tested, pass)).toBe(true);
    expect(canSave({ ...values, secret: "another" }, tested, pass)).toBe(false);
    expect(canSave({ ...values, prefix: "other/" }, tested, pass)).toBe(false);
    // Spaces the settings drop don't ask for another test.
    expect(canSave({ ...values, bucket: " koona-backups " }, tested, pass)).toBe(true);
    expect(canSave(values, tested, { ...pass, encrypt: true })).toBe(false);
  });
  it("says sizes as people read them", () => {
    expect(byteSize(12_400_000, "en")).toBe("12.4 MB");
    expect(byteSize(840_000, "en")).toBe("840 kB");
    expect(byteSize(12, "en")).toBe("1 kB");
    expect(byteSize(2_300_000_000, "en")).toBe("2.3 GB");
  });
});

describe("who made an archive (restore list)", () => {
  const archive = (computer: string, computer_id: string): ArchiveEntry => ({ key: `${computer_id}/x`, computer, computer_id, created_at: "2026-11-30T09:00:00Z", size: 1, sealed: true });
  it("is the computer's name, with the start of its id only when another computer has the same name", () => {
    const home = archive("macbook-pro", "a1b2c3d4e5");
    const office = archive("macbook-pro", "f6e5d4c3b2");
    const studio = archive("studio-pc", "0123456789");
    expect(archiveComputer(studio, [home, office, studio])).toBe("studio-pc");
    expect(archiveComputer(home, [home, office, studio])).toBe("macbook-pro (a1b2c3)");
    expect(archiveComputer(office, [home, office])).toBe("macbook-pro (f6e5d4)");
    expect(archiveComputer(home, [home, archive("macbook-pro", "a1b2c3d4e5")])).toBe("macbook-pro");
  });
});
