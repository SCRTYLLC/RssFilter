/**
 * app.js
 *
 * Node.js reimplementation of the MIT pset RSS trigger system.
 *
 * Dependencies:
 *   npm install rss-parser node-notifier
 *
 * Usage:
 *   node app.js
 *
 * Polls the configured RSS feeds every POLL_INTERVAL_MS and prints/alerts when triggers fire.
 */

const fs = require('fs');
const path = require('path');
const Parser = require('rss-parser');
const notifier = require('node-notifier'); // optional desktop notifications

const parser = new Parser();

// === Configuration ===
const POLL_INTERVAL_MS = 120 * 1000; // 120 seconds
const TRIGGERS_CONFIG_FILE = path.join(__dirname, 'triggers.txt');

// RSS feed endpoints for requested news channels:
const FEEDS = {
  CNN: 'http://rss.cnn.com/rss/edition.rss',
  CNBC: 'https://www.cnbc.com/id/100003114/device/rss/rss.html',
  BBC: 'http://feeds.bbci.co.uk/news/rss.xml',
  Reuters: 'https://ir.thomsonreuters.com/rss/news-releases.xml'
};

// helper: sleep async
const wait = ms => new Promise(res => setTimeout(res, ms));

// === NewsStory class ===
class NewsStory {
  constructor(guid, title, description, link, pubDate) {
    this.guid = guid;
    this.title = title;
    this.description = description;
    this.link = link;
    this.pubDate = pubDate instanceof Date ? pubDate : new Date(pubDate);
  }

  get_guid() { return this.guid; }
  get_title() { return this.title; }
  get_description() { return this.description; }
  get_link() { return this.link; }
  get_pubdate() { return this.pubDate; }
}

// === Trigger base and implementations ===
class Trigger {
  evaluate(story) { throw new Error('evaluate() must be implemented'); }
}

// Phrase trigger helper: normalize text by replacing punctuation with spaces,
// collapsing whitespace, lowercasing.
function normalizeText(text) {
  if (!text) return '';
  // replace punctuation with spaces
  // punctuation defined by ASCII punctuation characters
  const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;
  let s = text.replace(punctuation, ' ');
  s = s.toLowerCase();
  // collapse multiple whitespace to single space, trim ends
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

class PhraseTrigger extends Trigger {
  constructor(phrase) {
    super();
    this.phrase = phrase.toLowerCase().trim();
    this.nphrase = normalizeText(this.phrase);
  }

  // returns true if the exact phrase (words consecutive) appears in text
  is_phrase_in(text) {
    const ntext = normalizeText(text);
    if (!ntext || !this.nphrase) return false;
    // use word boundaries: check if phrase appears as a contiguous substring
    // because punctuation has been replaced with spaces and multiple spaces collapsed,
    // consecutive words remain consecutive.
    return ntext.split(' ').join(' ').includes(this.nphrase);
  }
}

class TitleTrigger extends PhraseTrigger {
  evaluate(story) {
    return this.is_phrase_in(story.get_title());
  }
}

class DescriptionTrigger extends PhraseTrigger {
  evaluate(story) {
    return this.is_phrase_in(story.get_description());
  }
}

// Time triggers expect an ISO-parseable time string or other formats supported by Date
class TimeTrigger extends Trigger {
  constructor(timeString) {
    super();
    this.time = new Date(timeString);
    if (isNaN(this.time)) {
      throw new Error(`Cannot parse time string: ${timeString}`);
    }
  }
}

class BeforeTrigger extends TimeTrigger {
  evaluate(story) {
    return story.get_pubdate() < this.time;
  }
}

class AfterTrigger extends TimeTrigger {
  evaluate(story) {
    return story.get_pubdate() > this.time;
  }
}

// Composite triggers
class NotTrigger extends Trigger {
  constructor(trigger) { super(); this.trigger = trigger; }
  evaluate(story) { return !this.trigger.evaluate(story); }
}

class AndTrigger extends Trigger {
  constructor(t1, t2) { super(); this.t1 = t1; this.t2 = t2; }
  evaluate(story) { return this.t1.evaluate(story) && this.t2.evaluate(story); }
}

class OrTrigger extends Trigger {
  constructor(t1, t2) { super(); this.t1 = t1; this.t2 = t2; }
  evaluate(story) { return this.t1.evaluate(story) || this.t2.evaluate(story); }
}

// === Filter function (Problem 10) ===
function filterStories(stories, triggerList) {
  const out = [];
  for (const s of stories) {
    for (const t of triggerList) {
      try {
        if (t.evaluate(s)) { out.push(s); break; }
      } catch (e) {
        console.error('Trigger evaluation error:', e);
      }
    }
  }
  return out;
}

// === parse RSS items into NewsStory objects ===
function rssItemToNewsStory(item) {
  // Most RSS items include guid or id; fallback to link or title
  const guid = item.guid || item.id || item.link || (item.title + '|' + item.pubDate);
  const title = item.title || '';
  const description = item.contentSnippet || item.content || item.summary || item.description || '';
  const link = item.link || '';
  // pubDate: attempt to parse item.isoDate or item.pubDate
  let pubDate = item.isoDate || item.pubDate || new Date().toISOString();
  if (typeof pubDate === 'string') pubDate = new Date(pubDate);
  if (isNaN(pubDate)) pubDate = new Date(); // fallback to now
  return new NewsStory(guid, title, description, link, pubDate);
}

// === Read triggers configuration (Problem 11) ===
// Format per MIT spec (CSV-like, comments //, blank lines)
// Example lines:
// t1,TITLE,Donald Trump
// t2,DESCRIPTION,global tariffs
// t3,AND,t1,t2
// ADD,t3
function readTriggerConfig(filename) {
  const raw = fs.readFileSync(filename, 'utf-8');
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('//'));
  const triggers = {}; // name -> trigger instance
  const triggerList = [];

  for (const line of lines) {
    const parts = line.split(',').map(p => p.trim());
    if (parts[0] === 'ADD') {
      // add the named triggers to triggerList
      for (let i = 1; i < parts.length; i++) {
        const name = parts[i];
        if (!triggers[name]) {
          console.warn(`ADD references unknown trigger '${name}'`);
        } else {
          triggerList.push(triggers[name]);
        }
      }
      continue;
    }

    // definition line: name,TYPE,args...
    const [name, type, ...args] = parts;
    if (!name || !type) continue;

    switch (type.toUpperCase()) {
      case 'TITLE':
        triggers[name] = new TitleTrigger(args.join(','));
        break;
      case 'DESCRIPTION':
        triggers[name] = new DescriptionTrigger(args.join(','));
        break;
      case 'AFTER':
        triggers[name] = new AfterTrigger(args.join(','));
        break;
      case 'BEFORE':
        triggers[name] = new BeforeTrigger(args.join(','));
        break;
      case 'NOT':
        {
          const ref = args[0];
          if (!triggers[ref]) throw new Error(`NOT references unknown trigger ${ref}`);
          triggers[name] = new NotTrigger(triggers[ref]);
        }
        break;
      case 'AND':
        {
          const [a, b] = args;
          if (!triggers[a] || !triggers[b]) throw new Error(`AND references unknown triggers ${a}, ${b}`);
          triggers[name] = new AndTrigger(triggers[a], triggers[b]);
        }
        break;
      case 'OR':
        {
          const [a, b] = args;
          if (!triggers[a] || !triggers[b]) throw new Error(`OR references unknown triggers ${a}, ${b}`);
          triggers[name] = new OrTrigger(triggers[a], triggers[b]);
        }
        break;
      default:
        console.warn(`Unknown trigger type '${type}' on line: ${line}`);
    }
  }

  return triggerList;
}

// === Polling / main loop ===
let seenGuids = new Set();

async function fetchAllFeeds() {
  const stories = [];
  for (const [name, url] of Object.entries(FEEDS)) {
    try {
      const feed = await parser.parseURL(url);
      if (!feed || !feed.items) continue;
      for (const item of feed.items) {
        const story = rssItemToNewsStory(item);
        stories.push(story);
      }
    } catch (e) {
      console.error(`Failed to fetch ${name} (${url}):`, e.message);
    }
    // small pause to be polite
    await wait(300);
  }
  return stories;
}

function notify(story) {
  // console output
  console.log('=== ALERT ===');
  console.log(story.get_title());
  console.log(story.get_description().slice(0, 300));
  console.log(story.get_link());
  console.log('pubDate:', story.get_pubdate().toString());
  console.log('=============');

  // optional desktop notification (short)
  try {
    notifier.notify({
      title: story.get_title().slice(0, 100),
      message: (story.get_description() || story.get_link()).slice(0, 200),
      open: story.get_link()
    });
  } catch (e) {
    // ignore if node-notifier fails on some platforms
  }
}

async function mainLoop() {
  console.log('Loading triggers from', TRIGGERS_CONFIG_FILE);
  let triggerList = [];
  try {
    triggerList = readTriggerConfig(TRIGGERS_CONFIG_FILE);
    console.log(`Loaded ${triggerList.length} triggers`);
  } catch (e) {
    console.error('Error reading triggers config:', e.message);
    return;
  }

  console.log('Starting poll loop. Poll interval (ms):', POLL_INTERVAL_MS);
  while (true) {
    try {
      const stories = await fetchAllFeeds();
      const newStories = stories.filter(s => !seenGuids.has(s.get_guid()));
      const alerted = filterStories(newStories, triggerList);
      for (const a of alerted) {
        notify(a);
      }
      // mark all fetched guids as seen
      for (const s of newStories) seenGuids.add(s.get_guid());
    } catch (e) {
      console.error('Error in main loop:', e);
    }
    await wait(POLL_INTERVAL_MS);
  }
}

// start
mainLoop().catch(err => console.error('Fatal error:', err));
