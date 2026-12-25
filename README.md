# D365FO PR Reviewer

**Review Dynamics 365 Finance & Operations (D365 F&O) pull requests on GitHub without reading raw XML.**

An Edge extension that turns the **Files changed** tab into a review by object: what changed in each table, form, class or privilege, what that does to existing data and code, and what is missing. X++ is shown as code, and everything uses F&O's own terms.

It is plain code. No AI, no server, no token, no GitHub Actions.

![A review of five changed objects. High in the enum ConRiskRating went from value 3 to 4, with the note: existing records stored as 3 will now read as Critical.](docs/review.png)

*A demo change with invented data.*

## Why

In F&O, one small change can touch a dozen XML files. GitHub shows them in alphabetical order, as XML. It can't tell you that:

- an enum value moved, so records that are already stored now mean something else
- an index became unique, so DB sync fails if there are duplicates
- `doUpdate()` skips the table's `update()` method and its extensions
- a chain of command method can skip `next`
- a new menu item has no privilege

This tool puts each of those right under the change that causes it.

## Install the extension

1. Download this repo (**Code > Download ZIP**, then unzip it) or clone it.
2. Open `edge://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the `extension` folder.
4. Open the **Files changed** tab of a pull request with F&O objects.

You need Edge 123 or newer. Chrome can load the same folder, but it has only been tested in Edge.

After an update, press the reload icon on `edge://extensions` and refresh the page.

## Use it

- **Readable | GitHub diff**, at the bottom right, switches between the two views. Your choice is remembered.
- **Line links** open that line in GitHub's diff, so you can comment there. **Back to where you were**, or the browser's Back button, returns to the same spot.
- **Reviewed** marks an object as done. If a new push changes that object, the tick clears.
- With more than 25 objects, each one starts as a single line, and a search box appears.

## Read the review

Objects are listed under their Visual Studio project (`.rnrproj`). In each project, objects that can affect stored data come first: enums and EDTs, tables, then data entities. After those come forms, menu items, X++, security and tests.

| You see | What it tells you |
|---|---|
| **What changed** | One line for each field, index, control, property or method. Click a method to open its X++. |
| **What that does** | Right under the change. A **!** marks something to check, not a mistake. |
| **What it is linked to** | Stored in, Used in, Written by, Shown on, Started by, Privileges, Roles. |
| **Not found** | What you would look for and miss: a privilege, a menu, a label, a test, or anything that uses a new field. |

Links are real ones only, such as a menu item's object, a control's data field, or a name used in X++. A name in a comment or a string does not count.

Edits with no effect (comments, spacing, and reordering where order means nothing) are folded away, but still named. Order changes in index fields, enum values, field groups and form controls are always shown.

<details>
<summary>How objects are grouped when they are in no project</summary>

- An object in no project joins the project it refers to most.
- If one project holds nearly everything, it is split by what refers to what, and each part is named after the object at its centre.
- A new model with 100 or more objects is one group.

</details>

## Privacy

- It uses the GitHub sign-in you already have in the browser, and talks only to GitHub.
- It downloads the pull request's diff and the repo as a zip, because objects that did not change can still use what did.
- Nothing is sent anywhere else. Only your ticks, your choice of view and your place on the page are stored, in your browser.
- Each file is rebuilt from the diff and checked against Git's own ID, so you never review a wrong version.

It stays away from pull requests without F&O objects.

## Command line

The same review, saved as a page on your computer. You need [Node](https://nodejs.org) 22 or newer, Git, and a local clone of the repo you review. There are no packages to install.

Review a pull request, by number or link:

```powershell
node analyze.js 123 --clone C:\path\to\repo --open
```

Compare two branches or commits, without GitHub:

```powershell
node analyze.js --base main --head my-branch --clone C:\path\to\repo --open
```

Write the review into the pull request as a comment, for people without the extension:

```powershell
node analyze.js 123 --clone C:\path\to\repo --post
```

`--post` uses the [GitHub command line](https://cli.github.com) (`gh`) and posts from your account. Run it again after a new push and it updates the same comment.

`node analyze.js --help` lists every option.

<details>
<summary>More about the command</summary>

- If `gh` is installed and signed in, it is used to get the title and the exact base. Without it, the tool compares with the default branch, and a squash-merged pull request needs `--base`.
- Your files and branches are never changed. The pull request is fetched into your clone under `refs/d365-pr-review/`.

</details>

## Limits

- **It does not judge logic.** It shows what a method updates and where. Whether that is right is up to you.
- **It only sees your repo.** A form or class in Microsoft's code, or in another repo, that uses a changed object is not listed.
- **Some writes are not found.** A field that is only written through a container, a map or a dynamic field ID does not show under Written by.
- Report layouts, resources and build files are listed, not read.
- A renamed object shows as one deleted and one new.

<details>
<summary>Size limits and other details</summary>

- If the repo's zip is over 60 MB or takes over 30 seconds, the extension uses only the files in the pull request, and says so at the top.
- The extension refuses a diff over 60 MB. Use the command for that one.
- It reviews the whole pull request, not a single commit from it.
- GitHub shows at most 300 files on a pull request page, so line links may not land on files beyond that. The review still has everything.
- A GitHub comment holds 65,536 characters. On a large pull request, `--post` includes what fits and says how many objects are left.
- Ticks are saved in one browser. In another browser they start again.
- It works on github.com. For a company GitHub address, change the addresses in `manifest.json`, `background.js` and `app.js`.

</details>

## Change it

The sentences that say what a change does are in [effects.js](extension/shared/effects.js), as fixed text for each kind of change. That is the place to add a check of your own.

| Where | What |
|---|---|
| `extension/shared/` | Everything both versions use: comparing objects, reading X++, following links, drawing the page |
| `extension/` | Getting the files from GitHub and placing the review on the page |
| `analyze.js`, `src/` | The command |
| `test/` | The tests |

Run the tests:

```powershell
npm test
```

Found a wrong or missing effect? Open an issue with a small example of the XML before and after.

---

[MIT licence](LICENSE). Not affiliated with Microsoft or GitHub.
