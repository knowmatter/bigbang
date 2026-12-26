# Design decisions

Why bigbang, gravity and universe are built the way they are, and what we tried and removed. How they work today is in [How it works inside](how-it-works.md).

A decision here isn't final. If you want to change one, bring a reason and a measurement: open an issue first.

**About the numbers.** They come from our own test runs in December 2026. Most were on one public project with four repositories and about 3,200 files, with a small, inexpensive model. That is enough to choose a direction, not to promise a result for your project.

## bigbang

### A skill, not a program to install

bigbang runs inside the AI tool people already have. It uses that tool's model, its access to repositories and wikis, and its permissions. So there is no server, no API key and no connector to build.

**The price:** it can't control the AI completely, and it must work in tools that differ a lot.

### A script leads the run

**Before:** bigbang was only written instructions, and the AI decided when it had read enough. In one run it read 58 of more than 3,000 files, and then listed things it hadn't read as things that nobody knows.

**Now:** a script decides everything that has one right answer: which files must be read, whether the notes cover them, whether citations exist, whether the run is complete. The AI does what needs judgement: reading, comparing, writing.

The script has no dependencies, so that it runs wherever Node.js is. Its YAML parser is copied into the skill for the same reason.

### Every handout ends with a code

**Before:** AI tools cut long output, or the AI shortened it itself, for example with `head`. It then took notes on a file it had seen half of, and nothing showed that.

**Now:** a handout is small enough for the tools we know, and its last line has a code that the next step needs.

### Notes are handed out again, page by page

**Before:** by the time the AI wrote the last pages, it no longer had most of what it had read in view. Facts from the notes never reached a page.

**Now:** the script gives it the notes that belong to each page, and at the end names the files whose facts are on no page.

### Read what explains the system, map the rest

Reading all code of a large project takes too long and costs too much. In our test project, a run read or opened about 230 of 3,200 files, and nothing told the reader what was left out.

We looked at three ways:

| Way | Why not, or why |
|---|---|
| Only an index of the code, no written pages | Loses what a page is good for: how parts work together, contradictions between documents and code, answers for people who don't write code, and something a team can review |
| Read everything | Too slow and expensive for a large project. A small project **is** read completely |
| **Pages from the documents, configuration and key code, plus a map of the rest** | Chosen. The pages explain the system. The map or a search finds the other code when someone asks |

The pages say which code was read and which wasn't. A gap that the reader can see does less harm than one they can't.

### The project skill looks in the source before the code map

**What we measured:** 20 questions, asked with and without the map, to an assistant that had the source on its computer. The map didn't help. Something else did harm: the skill hadn't said where the source was, so 17 of the 40 chats searched the whole disk, and in 6 the assistant said it couldn't find the answer.

After the skill named the folder of every source, we asked the 12 questions about code again. All 24 answers were right, against 16 of 24 before. The chats without the map needed fewer steps.

**So:** pages first, then the source, and the map only when the source isn't there. universe has both: the map to find a file by words that describe it, and a text search for exact names and values.

### Contradictions are a result, not something to perfect

When a document and the code disagree, the mistake is in the project, not in bigbang. Finding it is useful, so contradictions go on `open-questions.md`. But a knowledge base doesn't have to find them all, and we don't add steps for ever smaller gains.

### Removed: checking every documented statement on its own

The script used to collect statements from the documents, such as numbers and defaults, and ask the AI to look up each one. In two runs that was 230 statements. 14 were real contradictions, and by our estimate other steps would find most of those. We removed it, together with a check of version numbers that had found one real problem in four runs. That leaves about a quarter of the comparisons. We haven't yet measured a full run without them.

The rest stayed: conflicts that the AI notices while reading (about half of them real), and dead links, missing folders and unknown names, which code finds quickly.

### A second look before the end

**Before:** a sentence taken from a README read just as sure as one taken from the code. Unknowns stayed on the list although the answer was in a file nobody had opened.

**Now:** the script puts every doubtful statement next to the code. In one run, 20 of the 38 unknowns changed after it, and so did 5 of the 32 contradictions.

The script shows the likely parts of the code itself. When it only told the AI to open a file, the AI could open it without reading it.

### A receipt

Anyone can write "all checks passed" in a report. `finish` writes `run.json` with a fingerprint of every page, and `announce` and `verify` compare it without AI. That makes a later change visible, on any machine and in CI. It isn't a signature: someone who wants to forge it can.

### Only programs named `credentials` are read

A file such as `credentials.json` holds secrets and is never read. `credentials.ts` is a program that handles them and often explains how sign-in works. It is read, with secrets removed.

### General rules only

Each run shows something that could be better for that one project. We don't add rules for one project, neither in the script nor in the instructions. A rule must hold for others too, or it stays out.

## gravity

- **It changes only what a change affects.** A small update can be reviewed like any other pull request, and links to pages keep working.
- **The script finds the changes, the AI judges them.** Which lines moved, which pages cite a changed line and which revision was read last have one right answer. Before, the AI worked that out, and nothing noticed when it missed a page.
- **Line numbers that only moved are corrected by code.** Adding one import at the top of a file makes every citation of that file wrong, and the check still passes, because the lines exist. We tried it on a real project, with two versions that differ in 616 files: of 914 citations, 201 had only moved, and all 201 pointed to the same text again afterwards.
- **When the script can't tell, it says so.** It doesn't guess which of forty new lines replaced an old one: the citation is marked as gone, and the AI has to find the place.
- **Every affected page ends in a change or a written reason.** Otherwise "nothing to do" and "forgotten" look the same.
- **It never overwrites what people wrote.** Human notes stay, and pages edited by hand are noticed by their hash.
- **It never creates scheduled jobs.** It prints one for you to set up, because a job that runs on its own belongs to you.
- **It writes the revisions last.** An interrupted update then still knows what the last complete state was.

## universe

### It receives knowledge, it doesn't collect it

universe gets finished knowledge bases from bigbang. It needs no access to the hub, the wiki or the ticket system, and what people see in it can be reviewed in the hub before it is published.

### Agents are made by universe, not by people

One agent per project, from one template. So all agents follow the same rules, and an improvement reaches all of them at once. A team can set the tone with `assistant.persona` in its T0.

### Citations are checked by code

A model can cite a page it never opened. universe compares each citation with what the agent retrieved in that conversation, and crosses out the ones that don't match. A hit in a search of the code never counts: nobody has read that file yet. The others are plain links without a tick, because having read a source doesn't make the answer right.

### Code is read at the revision the knowledge base was built from

So pages, citations and line numbers fit together. The price: the agent doesn't see newer code until `/gravity` has run.

### SQLite, and searching by words

One file, no database server, and full-text search is included. That fits a tool that a team starts with one command.

There is no AI index (embeddings) and no vector database. In a small test, 17 commit messages served as questions and the files they changed as answers. Searching only the paths put a right file in the first ten results 9 times, and searching the full text of the files 8 times. The assistant in the test above also found its files by words. **We haven't yet measured universe's own search with real questions,** so this can change.

### One instance per audience

universe doesn't decide who may see which project. Until it does, projects with different audiences need separate instances. We say this clearly rather than offer a half-finished permission system.
