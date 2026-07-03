import { describe, expect, it } from 'vitest'
import { hostnameOf, isLink } from './url'

describe('hostnameOf', () => {
  it('extracts the hostname of an absolute URL', () => {
    expect(hostnameOf('https://example.com/path/page')).toBe('example.com')
    expect(hostnameOf('http://sub.example.com/')).toBe('sub.example.com')
  })

  it('returns null for an unparseable value', () => {
    expect(hostnameOf('')).toBeNull()
    expect(hostnameOf('not a url')).toBeNull()
  })
})

describe('isLink', () => {
  it('treats every URL as a link when there is no crawl domain (check mode)', () => {
    expect(isLink('https://example.com/', '')).toBe(true)
    expect(isLink('https://other.com/', '')).toBe(true)
    expect(isLink('garbage', '')).toBe(true)
  })

  it('classifies cross-host URLs as links in crawl mode', () => {
    expect(isLink('https://other.com/x', 'https://example.com/')).toBe(true)
  })

  it('classifies same-host URLs as pages (not links) in crawl mode', () => {
    expect(isLink('https://example.com/about', 'https://example.com/')).toBe(false)
    expect(isLink('https://example.com/', 'https://example.com/')).toBe(false)
  })

  it('honours subdomains as distinct hosts', () => {
    expect(isLink('https://blog.example.com/', 'https://example.com/')).toBe(true)
  })

  it('falls back to treating a URL as a link when its host cannot be parsed', () => {
    expect(isLink('garbage', 'https://example.com/')).toBe(true)
  })

  it('treats everything as a link when the crawl domain itself is unparseable', () => {
    expect(isLink('https://example.com/', 'garbage')).toBe(true)
  })
})
