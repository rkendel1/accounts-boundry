# Publish a policy

The text is approved by whoever approves legal text at Boundry. This repository versions it, shows it and records who accepted which
version. Nobody should write policy text here to make a feature work.

A document is a directory:

```
legal/boundry-terms/document.json     title, kind, applies_to ("all" or application ids), acceptance ("required" or "notice")
legal/boundry-terms/2027-01-15.md     one file per version
legal/published.json                  the digest of every published version
```

```
---
version: 2027-01-15
status: published
published: 2027-01-10
effective: 2027-01-15
material: true
summary: What changed, in one sentence. People see it when they are asked again.
source: Who approved it and where that is recorded.
---
The text: headings, paragraphs, lists, bold, links.
```

Then `npm run legal:lock` and open a pull request.

* `status: draft` is not shown anywhere.
* A future `effective` date shows the version as not in force yet, and puts it in force on that day (UTC).
* `material: true` asks everybody to accept again. `false` does not.
* After it is locked, a version cannot be edited or removed: the build and the server refuse. Publish a new one.
* Acceptance records the document, version, digest and time. A page left open while the text changed cannot accept the new text.

`kind` is `terms`, `privacy`, `cookies`, `acceptable-use` or `disclosure`. Sign-up opens by itself once a `terms` and a `privacy`
document that apply to `all` are in force. `legal/boundry-terms` and `legal/boundry-privacy` are there, waiting for their first version.

Facts the Boundry-wide privacy policy has to be true to: what is stored (README); one cookie, for sign-in, and no analytics; deletion
removes everything here except the record of accepted terms, which is kept without name or address; host backups outlive a deletion
until they rotate.
