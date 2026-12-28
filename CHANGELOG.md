# Changelog

All notable changes to the SAS MAS Scorer will be documented in this file.

## [3.5.0] - 2026-12-28

This release follows a performance and accessibility review of the whole app: 69 findings, each checked in the code before it was fixed.

### Added

- **Skip to main content** — the first Tab stop on every page jumps past the header and the sidebar. Opening a page moves the focus to it and screen readers announce its name
- **Column widths from the menu** — the column menu of a table changes a column's width, so it no longer takes a drag
- **Announcements for screen readers** — a finished score, batch or UI App run, a container that is ready or has stopped, bulk edits and checks in Rules Import, loading messages, and how many rows a search or filter leaves

### Changed

- **Large traced batches are faster** — with 50,000 records on a 276-node decision, the batch is worked out in 1.6 s instead of 6.6 s, and sorting the records list by path takes 0.25 s instead of 4.7 s; a search in the list no longer sorts it again. **Show trace steps** no longer works the batch out again or sends the player back to the first step, and **Distinct paths** shows 50 paths at a time
- **The filter preview only counts** — *rows would match* on SAS library tables counts the rows instead of copying all of them to WORK (about 3 to 4 times faster for filters that match many rows), and no longer pushes out the result the grid is reading
- **Leaving a page ends its run** — **Score a file** on an SCR endpoint and in a UI App stops sending rows when you leave the page; requests already under way still finish
- **Typing stays quick beside large results** — the score form, the SCR record form, UI Apps, Add tracing and the segmentation tree outline redraw only what changed
- **Fewer requests** — a module search with a type filter reads the module list once instead of twice, sorting a CAS table no longer counts its rows again, a CAS table's columns and preview rows are read together, and the running-jobs refresh waits for the previous one
- **Long lists open faster** — a Data module's entries are shown 100 at a time, and the Columns and Governance views draw their rows as you scroll
- **Keyboard focus is kept** — in dialogs whose buttons are busy or change, after adding or removing terms, tags, contacts and notes, when closing table tabs, panels, the decision player and container logs, when browsing folders, after loading a table into memory, and in the steps of a UI App
- **Easier to read** — field borders and red buttons have enough contrast, results of a previous run and diagram nodes off the path are marked instead of faded, and the current page in the sidebar has a bar
- **Windows high contrast** — the focused field and the selected tab can be seen
- **Narrow windows and 400% zoom** — page headers, job tabs and the compute context button wrap, so pages no longer scroll sideways
- **Delete Module** and deleting a UI App ask in a dialog

### Fixed

- A CAS table sorted by a column with repeated values could show some rows twice and leave others out, in the grid, in copies and in downloads. Sorted reads of very large tables take a little longer
- Closing the browser tab or reloading the page left the Tables page's CAS and compute sessions open on the server
- A slow answer for one module could replace the module opened after it, so its page, and **Delete Module**, showed the wrong module
- **Try again** on a page that failed to download did nothing until the app was reloaded
- Arrow keys, Home and End in a column menu of a table also moved the active cell and cleared the selection
- **Try again** in the table tree did not work from the keyboard, and the tree could drop out of the Tab order after filtering or collapsing it
- In full screen, Tab moved into the page hidden behind the table
- Heading levels were skipped on several pages, the job log could not be scrolled with the keyboard, and **Show more** and the UI Builder's structure list could not be used by voice under their visible names

### Security

- **semver 7.8.6** (moderate advisory: slow parsing of crafted version ranges), used by the desktop app's settings store

## [3.4.0] - 2026-12-27

### Added

- **Tables** — a new sidebar page to browse every CAS table (loaded or not) on every CAS server, and every table the compute session sees, and to read their rows. The sources are a tree: CAS servers with their caslibs, and the compute context with its libraries, each with an icon for its source type (file system, database, cloud storage and so on, with a two-letter mark) and a CAS or Compute badge. Long lists load the next part as they are scrolled. Open tables are tabs, named by the shortest qualifier that tells same-named tables apart (`HMEQ · Public` and `HMEQ · WORK`, adding the server or context only when needed)
- **Endless scrolling of rows** — a table's rows scroll without pages: the grid fetches the rows just ahead of the scroll and jumps straight to any row from the scrollbar or Ctrl+End. Filter with a SAS WHERE expression (quick filters from a column's menu write into it), search the text columns, and sort on up to three columns (click a header, Shift+click adds a key). Values are shown formatted
- **Copy and download** — select cells like a spreadsheet (drag, Shift+click, Shift+arrows, Ctrl+A, Ctrl+Space for a column) and copy them with Ctrl+C or **Copy**: they paste into Excel as cells and into Teams, Outlook and Word as a table. **Copy as** also copies them as CSV text or a Markdown table. **Download** saves the rows as filtered and sorted, up to a chosen number of rows, as an Excel workbook (plain numbers become Excel numbers, the header row is frozen; up to Excel's 1,048,575 rows) or as UTF-8 CSV
- **Find, favorites and recent** — the box above the sources finds tables anywhere: it filters the listed tables and searches SAS Information Catalog for every CAS and SAS table it knows, shown at the top of the tree. Star a table to keep it under **Favorites**; the tables you open are under **Recent** (both kept in this browser, per SAS Viya server)
- **Fast to come back to** — the sources tree, the open tables, their columns and their first rows are kept while the app runs, so leaving the page and coming back shows them at once; the row count and first block of rows are fetched as soon as the columns arrive, and scrolling renders once per frame. **Refresh** reads a table again
- **Compute context** — Compute tables are read through one compute session in the context shown in the page header (SAS Studio compute context unless another is picked there). It starts in the background when the page opens and is ended on sign-out
- **Load into memory** — a CAS table that is only saved in its caslib can be loaded into the page's own CAS session to read it; nothing is promoted and no one else sees it
- **Column statistics** — right-click a column header (or open its ⋮ menu) for its statistics beside the grid: values, missing, distinct, and for numbers the range, mean, standard deviation and percentiles, plus the 20 most frequent values with a bar each (click one to filter to it). They are computed where the table lives (CAS actions, or PROC SQL and PROC MEANS in the compute session) on the rows the current filter keeps; **Open as SAS code** shows exactly what ran, and **Copy** pastes them as a table
- **Columns, Profile, Details and Governance views** — each open table has five views. **Columns** lists every column with its type, length, format, label, catalog metrics and terms. **Profile** shows the profile SAS Information Catalog made of the table and how it changed. **Details** shows what the server reports about the table. **Governance** shows what SAS Information Catalog holds and lets you change it
- **Catalog edits** — from the Governance view, assign and remove glossary terms (on the table or a column), add and remove tags (asking first when removing a tag's last table would delete the tag), add and remove contacts, add and delete notes, set the review status, and run a new analysis of a CAS table and wait for its profile. Every edit is made as you, under your catalog permissions
- **Copy as a SAS DATA step** — **Copy as › SAS DATA step (DATALINES)** copies the selected cells (or the whole table, from a single cell, up to 50,000 rows) as a DATA step that makes them into `WORK.<table>` or a table you name, with `LENGTH`, `INPUT`, `FORMAT` and `LABEL` statements from the columns and the values as stored in `DATALINES` (`DATALINES4` when a value holds a semicolon)
- **Ctrl+Click selection** — Ctrl+Click (⌘+Click on a Mac) or Ctrl+drag adds another range of cells to the selection, Ctrl+Click on a header adds a column, and Shift+Click extends the current range; separate ranges copy as one block
- **Library summary** — right-click a caslib or library (or Shift+F10) for **Library summary**, **List the tables again** and **Copy the name**. The summary opens as a tab with what the library is, its totals (tables, rows, size, last change) and every table with rows, columns, size and last change, to filter, sort and open
- **Loaded CAS tables stand out** — in the table tree and the library summary, a table loaded in CAS memory is bold with a lightning bolt
- **Source type tiles in vendor colours** — databases, warehouses and cloud stores (Oracle, Snowflake, PostgreSQL, SQL Server and more) show their two-letter mark on a tile in the vendor's colour; no vendor logos
- **Glossary term details** — a term in the Governance and Columns views shows a short card on hover or focus (definition, type, status, parent, use) and opens its details on click: its place in the glossary, definition and all attributes, parent, child terms (searchable, growing as they scroll), related terms, and the tables and columns it is assigned to, which open in a tab
- **Table history** — the catalog keeps only the last few versions of a table's record. When you switch it on, SAS MAS Scorer writes a snapshot each time it sees a table's catalog record change (rows, columns, completeness, review status, terms, tags, contacts) to a CAS table in a caslib you choose, and shows small charts and a list of changes. The history starts at the first snapshot and says so
- **Profile view** — the catalog's profile of a table, as the catalog made it, for the latest analysis (with **Up to date** or **Table changed since analysis**): table figures with marks for what changed since the analysis before, a private-data warning, the description, review status, terms, notes, contacts and tags, coverage (languages found, the time period the dates cover, and the areas covered worked out from columns classified as places), and every column as cards or a table to find, filter and sort. A column's view has every metric under the catalog's own name and description, its distribution, most and least frequent values, patterns, classification and privacy, sentiment, keywords and languages of text, related columns, terms, notes and history, with **Previous** and **Next** to step through the columns
- **Compare analyses** — **Compare with an earlier version…** lists every version of the table's catalog record the catalog kept (each analysis, reload and edit, with the table's shape and review status at the time) and compares one with the latest: table and column figures, columns added and removed, description and review status before and after, terms, notes and contacts added since, a column quality grid, every column across every analysis, and charts over time with a band for the range of earlier analyses. The app's own table history adds its snapshots
- **Save the profile history as a CAS table** — writes the analyses as a table with a row per analysis and column (every metric, classification, privacy, label, terms and notes) to a caslib you choose, as you, promoted and saved; or downloads the same rows as CSV
- **Change a column's classification** — **Change classification…** (Profile column view, Governance) sets a column's classification the way SAS Data Governance does: the catalog keeps its suggestions and marks your choice, which stays after a new analysis. Classifications, privacy and patterns are labelled as worked out from a sample of rows (500 by default)
- **Open in SAS Data Governance** — the table header, the Profile and Governance views, and a column's view link to the asset in SAS Data Governance
- **Full screen** for a table — the table header button lets the view fill the window, covering the sidebar and the table tree; Esc goes back
- **Filter builder** — **+ Add filter** builds the filter from a column, a condition that fits its type (text, number, date) and values the catalog suggests (most frequent values with counts, the range), as chips that combine with All or Any; the SAS WHERE expression is shown under them, and **Edit as WHERE** turns simple expressions back into chips. Quick filters on a cell or header: **Only this value**, **Exclude this value**, **Only missing**, **Hide missing**
- **Catalog metrics in the grid** — a profile strip under each column header (completeness bar with filled, missing and blank, classification and privacy), catalog metrics first in the column statistics with **Open the full profile**, and search marks its matches in the cells

### Changed

- **Columns view** — shows the catalog's completeness, missing and distinct values, classification, privacy, terms (with their term type) and notes for the latest analysis, with marks for what changed; a column name opens its Profile view; **Profile all columns** is now **Count on the current rows**
- **Governance view** — compact: the review status is a list in the header, the description can be edited, tags, terms and contacts are found by typing (all catalog tags with their table counts, the glossary with term type, status and parent, users and groups), and a list of every column's classification and privacy with **Change…**
- **Details view** — cards for the table, its memory, its source file, its caslib and its catalog record, each with **Copy**
- **Review statuses from the catalog** — the review status offers every value SAS Information Catalog defines (No status, Approved, Needs review, Flagged, Warning, Other) with its description, read from the catalog
- **Governance view** — summary tiles at the top (review status, profile, completeness, terms, tags, contacts, notes) that move to their sections, counts in the section headings, and terms on the table and on columns listed apart
- **Compute libraries** — when the box above the tree hides some of a library's tables, the tree now says how many and why, and a library that reports tables but returns none says so with **Try again**
- **Faster on wide and long tables** — the grid draws only the columns in view and redraws only the rows that change, so scrolling a 200-column table and drag-selecting stay smooth (about 12 times less work per scroll step); after a fast scrollbar drag the rows in view are read first instead of waiting behind every block passed on the way (about 6 s to under 0.5 s at 150 ms a read); typing in the row search, selecting cells or a status line no longer redraws the other tabs; the Profile view's Find box filters hundreds of columns without lag; the table tree stays quick with thousands of tables listed and while the compute session works; a large copy reads its rows 2,000 at a time (a 20,000-row copy about 4 times faster); catalog reads for wide tables and a caslib's library summary send their requests side by side; a history archive is read once, not again after each edit; the Columns, Profile, Details and Governance views and the statistics panel load when first opened, and the Tables page's styles load with the page, so the rest of the app starts with a quarter less CSS
- **Profile and Governance run the analysis** — when a table has no profile yet, the Profile view starts the catalog analysis itself (no detour through Governance), and Run a new analysis in its header does too; both views show the same run, so switching tabs while it runs loses nothing
- **Loaded here shows as loaded** — a table loaded into the page's own CAS session shows as loaded ("loaded here") in the table tree and the library summary, and opens without asking to load it again; when the session ends, it shows as not loaded again
- **Clearer column headers** — columns are sized from their header text as drawn, and with the profile strip on, from the classification too, so names and classifications are no longer cut short; the privacy badge shows in words where there is room and as its icon alone where there is not, and anything that must be shortened ends in "…" with the full text in its tooltip
- **Profile of wide tables** — column cards and quality rows are drawn 60 at a time as the list is scrolled (a 580-column profile opens in about 1–2 s instead of 10), and the cards' most frequent values are read for many columns at once (half the requests)
- **Downloads use less memory** — CSV and XLSX downloads are written block by block as the rows arrive (a 200,000-row CSV peaks at about a quarter of the memory), so large downloads no longer risk running out
- **Sorted or filtered Compute tables scroll quickly** — the sorted or filtered result is kept as a WORK table (the last four are kept), instead of a view that sorted the whole table again for every block of rows; statistics and the table profile wait behind the grid's reads in the CAS and compute sessions
- **Faster column statistics on Compute tables** — the counts of rows, missing and distinct values come from the same pass that finds the most frequent values, instead of reading the column twice (about half the time on 2 million rows, up to 3 times faster on columns with many distinct values)
- **Flow diagrams look as they did before 3.2.0** — the diagram layout library (dagre 3.1.5) orders sibling branches as dagre 3.0 did: all 326 decision flows on our test environment are laid out exactly as before 3.2.0, so the 14 Yes/No pairs that swapped sides then swap back. No nodes overlap and the number of crossing lines is the same. Segmentation trees are unchanged
- **More Parquet files open** (hyparquet 1.35): DECIMAL, LIST, MAP, DATE and JSON columns declared only through their logical type are read, timestamps before 1970 are rounded to the containing millisecond, and large Parquet files read faster
- **Library updates**: axios 1.23, React Router 7.18.8, and Electron 45.8.2 for the desktop app; in the build tools, electron-builder 26.18.1, ESLint 10.17, typescript-eslint 8.77 and globals 17.15

### Fixed

- Tables with more than 1,000 columns showed only the first 1,000 in the Columns, Profile and Governance views; every column is read now
- Two column statistics of a Compute table run at the same time could overwrite each other's results; each now runs in one turn of the session

### Security

- **cross-spawn 7.1.2** (critical advisory: command and argument injection on Windows) in the build and lint tools, through `npm audit fix`; nothing the app ships changes

## [3.3.0] - 2026-12-14

### Added

- **Decision trace for a single run** — a decision that writes a `decisionTrace` DataGrid output (one row per rule set, rule fired, branch taken and watched value, in the order they ran) gets a **Decision trace** card under the results on the Execute page. It replays the run on the decision revision the module was published from and says in words which rule sets ran, which rules fired and why, which way each branch went, and where and why the path stops when the trace does not say. Rules are matched by name in the rule set version the trace names; a rule set row stamped with another version than the decision uses, and a trace from another decision revision, are flagged. The trace and its working variables leave the results table and sit in collapsed sections of the card. Nothing is worked out from the decision's logic: what the card says comes from the rows the runtime returned and from SAS Intelligent Decisioning metadata
- **Play a run on the flow** — **Open on the flow page** opens View Flows at the revision that ran, with the path drawn on the diagram (nodes on the path ringed, the current step tagged "Now", the edges taken drawn heavier, the rest dimmed) and a player beside it: the steps, first / previous / play / next / last, what the trace says about the current step, the watched values so far, and the run's inputs and outputs. Played runs are kept in the browser tab until it closes
- **Traced batches** — when the rows of a file upload or CAS table batch return a decision trace, the results get a **Path** column (the row's path in a few words, the number of rules fired, and **▶ Play** to play the row on the decision) in place of the trace outputs. A **Table | Paths on the decision | Sankey** switch stays on the Execute page: **Paths on the decision** draws every row on the decision revision that ran, with the summary and rule coverage, and plays any row there, or the rows ticked in the table with **Play ticked rows**; **Sankey** shows the batch as a Sankey in place of the table: any record plays through the view with the same player as on the flow, its way drawn up to the step the player is at
- **Flow of records** — opens a traced batch on the flow at the revision that ran: edges drawn as wide as the share of rows that took them, each node tagged with its count (nodes no row reached dimmed), and above the diagram the record counts, the outcomes by output value, the distinct paths, and rule coverage (which rules of each rule set version fired, and which never did — untested by these rows, not unreachable). Every count, node and edge lists its rows; a node's list says what each row did there and splits the rows by the way they left. Any row plays on the flow, starting at the node it was listed from, with previous and next record
- **Sankey views of a traced batch** — a **Sankey** tab beside the summary draws the batch as flows: **Rule set flow** (the rule sets each record reached, ending in an output value), **Reasons** (each outcome split by the rule that decided it), **Inside a rule set** (one column per IF chain: the rule that fired in it, or none), **Decision paths** (every node, Start to End) and **Variable journey** (a watched variable's value after each step that set it). Straight stretches every record takes are drawn as one node unless **Show every step** is on. Every node and link has a tooltip, opens its records, and can be shown as a table; a view exports as its links in CSV or as Markdown with a Mermaid `sankey-beta` diagram. The deciding rule is the last rule that fired and assigns the output in the rule set version's metadata; complex actions are never assumed to assign anything
- **Funnel** — a **Funnel** tab shows how many records each rule took out on the way to an output value (for example *decline*): bars for the records left in, taken out and not explained by any known rule, with **First** credit (the first knock-out rule a record met) or **Every** knock-out rule. Every bar opens its records
- **Records list** — the list a count, node, edge, rule or bar opens can be searched (row, outputs, path), sorted by row, an output or the path, narrowed by chips (the rule that fired at a rule set, or the way out of a branch), and ticked; the ticked rows **Download CSV** with their inputs and outputs, or **Save as scenarios** for the decision in SAS Intelligent Decisioning
- **Compare with the rest** — a tab of the records list ranks the inputs, and the watched values as they stood on reaching the node, by how differently they are distributed in the listed records than in the rest of the batch: box plots for numbers (Kolmogorov–Smirnov distance), shares for categories (total variation distance). It is labelled association, not cause, says how many records it rests on and compares nothing with fewer than three records on a side
- **Rule coverage report** — the coverage of a traced batch also counts the branch arms taken, lists the arms, and leaves out (and names) branches the trace cannot speak for: no branch row, or paths that stop before them. A **Pass mark** per decision (kept in the browser) shows Pass or Fail when rules fired and arms taken both reach it. The report exports as CSV or Markdown, and the latest figures per decision appear in a new **Rule coverage** column on the Test Coverage page for the rest of the browser tab
- **Add tracing** — **Add tracing** on a decision's flow page adds the trace to the decision in SAS Intelligent Decisioning: a start node that creates `decisionTrace`, a trace action in every rule (with an optional reason and a value to show with it), a marker at the start of the branch arms (from the Branches level, with an optional reason; one arm per branch, the last without a reason, is left without a marker and read from the trace when none of the others wrote a row) and, for up to five watched variables, a value row after each step that writes them (Values level): a traced rule set writes those rows itself, in a last rule `decisionTrace_values`, so only other steps get value markers. It asks whether to change the current version or create a new minor or major version, and the level every call is traced at (Rules, Branches or Values), which is kept in the decision: callers send nothing for it. Only the steps the level needs are added, the trace start is a single node, and the dialog says how many trace steps the decision gets. Each traced rule set gets a new minor revision built from the revision the decision uses. Markers append their rows through one shared rule set, **Add trace row** in `/Public/MAS Module Scorer`, which is created and locked the first time (this needs write access there). The dialog lists what will be written before anything is, and running it again replaces the trace, keeping the reasons and the watched variables. Rule sets that only write trace rows by hand block it until they are removed. Sub-decisions and parallel processes are not traced inside. Nothing is published
- **Rules Import: Add trace actions** — in Review & Fix, **Add trace actions** puts a `decisionTrace_entry` rule first in every rule set of the file, which types the trace variables and writes the rule set row from trace level 1. After the import the app writes the rule set's ID into that rule and adds the trace action to every other rule through the rules API, in the revision the import made. The rule import refuses `if` in an action, so a rule's trace cannot travel in the CSV and still wait for the trace level. **Add tracing** on the decision recognises rule sets traced this way and takes them over
- **Node path of a local container request** — in the desktop app, **Score one record** on a container the app runs shows the nodes a decision ran, with the time each took and the total, read from the container's log (logger `App.tk.SID.Perf` at DEBUG, which new containers now get by default as an ordinary, removable variable). The log lines carry no request ID, so the app marks the log before the request and says so when another request ran at the same time. Branch and condition nodes write no line
- **Run all scenarios on the flow** — when the runs of **Run all scenarios** return a decision trace, **Flow of records** opens them on the flow like a batch, each record named after its scenario, so coverage, the Sankey views and the funnel work across a test suite

### Changed

- **A played path follows the arm markers** — SAS Intelligent Decisioning gives each new decision revision (locking one to publish it makes one) new step and case IDs, so a branch row can name IDs the revision on screen no longer has. A branch is now also matched by the marker at the start of its arm, whose values are copied into every revision
- **Trace steps are hidden on View Flows** — the nodes decision tracing adds (the trace start, the arm and value markers and their **Add trace row** steps) are left out of the diagram, its edges running past them, so a traced decision looks as it did before. **Show trace steps (N)** next to Find node shows them; the choice is kept in the browser. Played paths and record counts are drawn the same either way
- **Copy from the trace player** — **Copy path and values** copies the played run as text (each step with what the trace says, the watched values, inputs and outputs); **Copy** on the watched values, inputs and outputs copies that section as tab-separated name and value lines that paste into a spreadsheet
- **Keyboard shortcuts in the trace player** — ← and → step, Home and End go to the first and last step, Space or K plays and pauses, and Shift+← / Shift+→ move to the previous and next row; listed in the player, they act only while the focus is in the player or its diagram (or nothing is focused and the player is in view), and **Use keyboard shortcuts** turns them off. In the rows lists, each row number is a ▶ play button with a line saying what it does
- **Inside a rule set on the paths** — selecting a rule set node on Paths on the decision (or on a single run's Path on the decision) opens a panel with its rules in order, framed as IF / ELSE IF chains: for a batch, how many of the rows that reached the step each rule fired for (with Never fired), linked to those rows; for the played row, which rules fired, in order, with the trace's reason and value, and the watched values after the step; the conditions and actions from the rule set version; and a link to the Sankey view Inside a rule set. The panel can follow the player. Fired is read from the trace, the rest from the metadata; Did not fire is not split into not met and not reached, as the trace does not say
- **Easier trace replay** — **▶ Play** on a row moves the focus to the player, and **Back to the table** returns to that row; **Show** on a traced row says in words what its trace says, with **Play this row**; the view switch is a labelled segmented control with a hint for traced batches; a revision that cannot be read is one warning above the table instead of a tooltip on every row; the player gets **Path complete / Path stops** as a badge with **Why it stops**, a speed choice and **Play again**, and keeps a batch row's outputs open; the single-run Decision trace card folds its step-by-step text while the diagram is shown, and each line moves the player to its step; Paths on the decision no longer repeats the Sankey as a tab; play, row and link are the words throughout; the **Add tracing** dialog says branch paths and trace steps instead of arms and markers, marks Branches as recommended, says why at most five variables can be watched, and keeps a summary line in view
- **Load traces from a table** on the decision flows list reads traced records from a CAS table and opens them on the decision they belong to, in the same views as a traced batch. Only the caslib's loaded tables with a column a trace can be read from are listed (one CASL action checks the whole caslib; **Show all loaded tables** lists the rest). The decision and the version that ran come from the table: its `_decision` and `_ver` columns, or the decision row each trace starts with. Rows of another decision or version are left out and counted. It replaces the button on a decision's flow page
- **Flow page traces match the Execute page** — while a run is played or a batch is shown on a decision's flow page, a rule set node opens the same **Inside** panel as on Paths on the decision (rules in order, counts per rule, what the played row fired, **Follow the player**, and the Sankey view Inside a rule set), with **Node details** for the side panel. Playing a row moves the focus to the player
- **Descriptions shown whole** — everything SAS Intelligent Decisioning returns is shown: the decision description on Module Details and the descriptions in the Decisions and segmentation tree lists are cut to a few lines with **Show more** / **Show less**; on a decision's flow page the variables table wraps descriptions and names instead of cutting them, and the side panel's variable, model and REST parameter tables show each description under the name instead of only on hover
- **Long values wrap in the batch results** — output columns of the batch results wrap long text instead of stretching the row, and text past four lines is cut short, with **More** to show all of the row's text in the table (and **Less** to cut it again); the records list of a traced batch does the same
- **Rule coverage leaves out trace-only rules** — a rule that only writes trace rows (the rule set row of a traced rule set) is not counted as a rule under test, and a rule set made of nothing else is left out

### Fixed

- **UI App run logs keep long inputs and outputs whole** — each run's row was written as SAS string literals, which cut `inputs` and `outputs` at 32,000 characters (a traced decision's output passes that quickly) and left JSON that no longer parses. The row is now loaded into CAS as CSV, with every text column typed as varchar, and appended to the table as before; existing log tables keep working
- **Module and job searches ignore case** — the MAS and Job Execution services match `contains()` with case and refuse `lowCase()` and `upCase()` in a filter, so typing `motor` did not find *Motor Claims*. The All Modules search now also matches the module ID (always lower case, with spaces as underscores), and both it and the Job Monitoring history search try the text as typed, in lower case, in upper case and capitalised
- **Rules Import works as the page's first change** — the rule import accepts only `multipart/mixed` answers, so the service's request for a CSRF token came back as an empty 406 instead of a 403, and an import made before any other change in the browser session failed with "Request failed with status code 406". The app now takes the token from that answer too and sends the import again
- **Rules Import no longer passes `else` rules** — the rule import refuses the `else` conditional (it accepts `if`, `elseif` and `or`), so a file with one passed every check and then failed. An `else` rule is now an error, and **Auto-fix formatting** turns an `else` rule without conditions into `elseif`, which imports and which SAS Intelligent Decisioning runs as `else`

### Security

- **unzipper 0.12.5** (GHSA-2756-j7rr-9464, a Zip Slip path check that could be bypassed), which `read-excel-file` and electron-builder pull in; a lockfile update only. `npm audit --omit=dev` finds nothing again

## [3.2.0] - 2026-12-02

### Added

- **View API Call for SCR endpoints** — the endpoint page shows Python, JavaScript and SAS code that scores the endpoint, like View API Call for MAS modules: one record, or many (CSV rows in parallel, or a SAS table through `proc ds2` threads). For a container in batch mode the code sends numbered rows: one batch, or batches from a CSV file (Python, JavaScript) or a SAS table (SAS). No authentication is sent, as SAS Container Runtime has none. Every example was run against a SAS Python Runtime endpoint and a batch-mode SAS Container Runtime container

### Changed

- **Build tools on current major versions** (no change to the app itself): ESLint 10 with typescript-eslint 8 and a flat config (`eslint.config.js`, replacing `.eslintrc.cjs`; the same rules, plus ESLint's newer recommended checks), eslint-plugin-react-hooks 7 (the two classic hooks rules) and electron-builder 26. The desktop app packs the same Electron executable and fuses; its Windows installer is a few MB larger with the newer NSIS
- **`dist.zip` is written by `build-scripts/zip-dist.mjs`** with Node's own zlib instead of `bestzip`: the same layout (the files at the archive root), entries in a fixed order, no dependencies
- **`npm ci` is mostly quiet**: 4 deprecation warnings instead of 13, and `npm audit` 6 moderate findings instead of 20; what remains sits inside electron-builder 26's own dependencies (`glob@7`, `rimraf@2`, `inflight`, `boolean`, `minimatch`), the newest electron-builder there is. Nothing in the packages the app ships. The install script of `electron-winstaller` (Squirrel installers, not built here) is denied in `allowScripts`
- **The SAS Job Execution build checks its own output** — `npm run build:jobdef` fails unless `dist-jobdef` holds one HTML file with every script and style encoded and no `{{` (`build-scripts/check-jobdef.mjs`). The encoding now runs after `vite-plugin-singlefile` has inlined the bundle, which its 2.3.4 update needs: without that, the HTML was more than twice the size and not encoded, while the build still succeeded. The checks on every pull request now also build the web app and the Job Execution HTML
- **Flow diagrams: some Yes/No branches swap sides** — the diagram layout library (dagre 3.1) orders sibling branches differently. Across the top level of the 262 decision flows on our test environment, 25 diagrams look different and 14 of 253 Yes/No pairs swapped sides; no nodes overlap, and the number of crossing lines is the same. Segmentation trees are unchanged
- **Parquet files with `DELTA_BYTE_ARRAY` columns now open** (hyparquet 1.33). Files compressed with gzip, zstd, Brotli or LZ4 still can't be read in the app
- **Library updates**: Electron 45.5.0 (desktop app), React Flow 12.12 (diagrams), vite-plugin-singlefile 2.3.4 and ESLint 10.16
- **Dependabot** watches the npm packages weekly, grouped into the packages the app ships and the build tools; major versions are left for a manual upgrade

## [3.1.0] - 2026-11-27

The start of the redesign. The UI app builder becomes canvas first, building the app on the page as its users will see it and using the whole window, and every list in the app shares one layout: quick-filter chips, search, and a ⋮ menu in each column header to sort, filter and hide columns.

### Changed

- **UI app builder, canvas first** — the app's structure on the left, the app drawn with its real widgets in the middle, and an inspector on the right. Select a field to configure it: **Step 1 · Choose a widget** shows the widgets its type can use, **Step 2 · Fine-tune** holds the settings. Click the app title for the app settings and a section title for that section. The canvas never shows made-up values: results show **--** until the app runs
- **App structure** on the left — the sections in page order with their items marked **IN**, **OUT** or **TEXT**, the run button where it sits, **+ Add** under each section (an input or result not on the page yet, or a text block), **+ Add section**, and a **Not on the page** list
- **Drag and drop** — drag a field from the structure onto the page, drag fields by their grip to reorder them or move them between sections, and drag a widget from the inspector onto a field to change it. Every drag has a click or keyboard equivalent; the **×** on a field, **Delete** on the selected field or **Remove** in the inspector removes it, and **Undo** brings it back
- **New apps start with every input and result on the page**, in an Inputs and a Results section. **Add every field** puts them back if the page is emptied
- **The builder uses the whole window** — the navigation sidebar is put away while you build, and the breadcrumb and action bar sit above the canvas instead of in a page header, so the field list, canvas and inspector get the height and width
- **Action bar** — save status, **Undo**, **Edit** / **Preview**, **More** (Share, Replace or re-sync module), **Save & Run** and **Save**
- **Signature banner** — only fields whose parameter left the signature are flagged; parameters without a field are listed on the left instead
- **Widths** — 1/3 is offered only with three columns (below that it was drawn as 1/2 anyway), and a table always uses the full width
- A module MAS lists no steps for, or whose steps can't be read, now says so in the builder (with MAS's answer) instead of *Could not initialize builder*
- Going straight from one app's builder to another's (for example with **Back**) now opens the second app instead of keeping the first one's fields
- Saved apps open unchanged; the new settings below are optional, so older apps, exported files and shared links still load
- **Module Details** — the breadcrumb **All Modules › module**, the Module ID in the information card instead of under the title, outlined **Execute** buttons, a new **UI Apps built from this module** card (with Open and View all UI apps), and the danger zone as a plain card; **Back to List** is gone (the breadcrumb does it)
- **Execute page** — the three modes are underline tabs (arrow keys move between them), **Select Different Step** is **Select Step**, and the module name moved from under the title into the breadcrumb
- **UI Apps page** — the shared list toolbar (chips by where the apps score, with counts, and search), the number of apps beside the title, and **Duplicate**, **Export** and **Delete** in a ⋮ menu on each card; the delete confirmation names the app
- **Decision flow page** — the breadcrumb **Decision flows › name** replaces **Back to list**; the workflow chip sits beside the name, **Export Markdown** at the top right, the MAS module and **Open in SAS Intelligent Decisioning** on the row below (an out-of-date module's note as a full-width warning), and the ID, version, nodes, validation, dates and authors in a four-column grid. **Find node** and the legend moved into a column left of the diagram (above it below 1100 pixels), so the legend no longer covers nodes
- **Segmentation tree page** — the breadcrumb **Segmentation Trees › name** replaces **Back to list**, the SAS Intelligent Decisioning link sits at the right of the title row, **Test whole tree…** is the main button, and the view tabs (now **Diagram**, **Outline**, **Icicle**, **Split**) sit above the find bar
- **Sidebar: last module and last UI app instead of the recent lists** — the **Recent UI Apps** and **Recent Modules** lists are gone. Under the pages the sidebar keeps the module you last opened (**Current Module** while it is open, **Last Module** after, with the number of saved UI apps on it, **Details** and **Execute Score**) and the UI app you last ran or edited (**Current UI App** / **Last UI App**, with **Run** and **Edit**). Each appears only once you have opened one, and their links sit on one row, so the sidebar fits a laptop screen without scrolling. The **Navigation** caption is no longer shown. Breadcrumbs use › between levels
- **Stat tiles** — the figures on Test Coverage, Publishing Overview and Job Monitoring carry a short colour bar beside the number instead of a coloured left edge. Test Coverage shows its five figures in one row, overall coverage first, instead of a ring beside four tiles; the Test Health tiles match
- **One list layout** for All Modules, View Flows, Segmentation Trees, the Job Monitoring history, Publishing Overview's deployed items, Test Coverage's assets and the saved SCR endpoints: the count beside the title, quick-filter chips with counts, search, and the table in a card. Each column header sorts and has a **⋮** menu: sort ascending or descending, **Filter by …** for columns that offer it, **Hide column** and **Show hidden columns** (remembered on that computer). A filter in use shows as a tag beside the chips. The whole row opens the item; other actions moved from Actions or Links columns into a **⋮** at the row's end
- **All Modules** — type chips (**All**, **Decision**, **Data**, **Model**) with counts, instead of the Type dropdown, which did not offer Data. The name column shows the description (or the ID) and a tag with the number of saved UI apps on the module. The **Actions** column (**View**) is gone
- **View Flows** — chips by MAS module (**Published**, **Not published**, **Module removed**), a **Modified by** filter in that column's menu, and every column sorts (name only before)
- **Segmentation Trees** — chips **Created by me** (the signed-in user, read from SAS Viya) and **Changed in the last 30 days**, a **Modified by** filter, and every column sorts
- **Publishing Overview** — the Kind, Destination and Code Type dropdowns became kind chips (**Decision**, **Model**, **Other**) and **Destination** / **Code type** filters in those columns' menus; every column sorts, newest first. A row opens the module's page (MAS destinations) or the flow
- **Publishing destinations** — a list beside the chosen destination's details (labels over values) in one card, instead of a grid of cards that each expanded; Up / Down move through the list, and **Show its N deployed items** filters the deployed items table to that destination
- **Test Coverage** — the Coverage dropdown became chips (**Covered**, **No tests**, **At risk**) with counts, the Type dropdown a filter in the Type column's menu; a covered asset's whole row expands it, and the link icons moved into the row's ⋮
- **Job Monitoring** — the history's state chips and search share the list layout; the chevron column is gone (the row opens the job). The running-job cards are plain cards with **Created by**, **Type**, **Started** and **Elapsed** as labels over values and an outlined **Monitor**; the state badge's dot pulses instead of the whole badge, so its word keeps full contrast, and with nothing running a grey box says so. **Job detail page**: the state badge sits beside the name, and the facts (created by, type, started, elapsed, ended, application, ID) are labels over values in a card, with *Rerun is not offered* as an info note in it; **Rerun with changes…** and **Delete job…** moved into a ⋮ menu beside **Refresh** and **Rerun**. The log's **Show** dropdown became chips with counts (**All lines**, **Errors and warnings**, **Errors**); auto-scroll and **Refresh now** show only while the job runs, Copy and Download only once there is output, and no output is a grey box instead of an empty black panel. **Parameters** uses the shared list layout (chips **All** / **Changed from default**, search, sortable columns)
- **SCR Endpoints** — the saved endpoints list gets runtime chips, a Mode filter, and **Remove** in the row's ⋮

### Added

- **One file intake** for Schema → Code, Rules Import and the Execute page's file upload: a dashed drop area with **Browse files** and the accepted types, which shrinks to one row (name, format, **Choose another**, **Clear**) once a file is loaded. Schema → Code and Rules Import have an **Upload file** / **Paste text** switch above it; **Rules Import can now take pasted CSV** (**Validate & Continue**). The Execute page's upload drops its *Batch File Upload* heading (the tab names it)
- **Movable run button** — drag it on the canvas, or set **Run button position** in the app settings: at the top, after the inputs, or at the bottom. New apps start with it after the inputs; apps saved before 3.1 keep it at the bottom, where the running app has always shown it
- **Colours** — a **Run button colour** for the app and a **Colour line** beside any section: the same quick colours as the environment colour in Connection Settings (SAS blue, Light Blue, Midnight Blue, Pink) or a custom colour. The button's text turns white or black, whichever is easier to read, so it always meets the WCAG 2.1 AA contrast level
- **Date and Date and Time widgets** — a date picker, or a date and time picker, for a numeric input, sending the number MAS expects (days, or seconds, since 1 January 1960; MAS rejects dates sent as text) and showing it under the picker; for a result, a readable date or date and time. Times are sent as picked, with no time zone shift. For modules published from SAS Intelligent Decisioning, the builder reads the decision's variable types and gives date and datetime variables the right widget, offering only that one of the two
- **Tabs and steps** — an app can show its sections as tabs (keyboard navigable) or as steps with Back and Next (Next checks that step's fields; the run button is on the last step with inputs). After a run the first tab or step with results opens; a blocked run opens the one with the first problem
- **Score a file** — an app can let its users upload a CSV file and score every row: columns matched to inputs by name or label, the same checks as a single run (failing rows are not sent and say why), four rows at a time with progress, Cancel and retries, a results table and a CSV download of all rows. Dates can be written as `2026-11-24`
- **Download results** — an app can offer the last run's inputs and results as a CSV or JSON file, with buttons under the results
- **Messages after a run** — the app author's own messages, shown under the results when a result equals, does not equal, is above, is below, is between or is missing a value; each with a kind (information, success, warning, problem) and an icon. Every matching message is shown, in order. Only the returned values are compared
- **Model information panel** — for apps on a module published from SAS Model Manager: the model's name, project, version, role, algorithm, target, tool, selection statistic and last change, read when the app opens, with a link to the model and a note when the model changed after the module was published
- **Write each run to a CAS table** — an app can append every run (inputs and results as JSON, user, time, status, latency) to a CAS table it creates on the first run; a failed write shows one note naming the table and never holds back the results
- **Save as test case** — apps on decision modules can offer a button that saves the last run's inputs and results as a scenario of the decision, with the Execute page's dialog
- **Show only when** — a field can be shown only while another field meets a condition (is, is not, above, below, between, has a value, is missing). A hidden input is not checked and sends its default value, or missing
- **Run history in apps** — an app can show the last 20 runs under its form, with Restore inputs and a compare of two runs, as on the Execute page; kept per app in the browser tab
- **Prefill from the link** — an app link can carry input values (`&income=50000&start=2026-11-24`) that fill the form when it opens, with a note naming them; the app never runs on its own. The Share dialog has **Fill in values (optional)** to add them
- **Options from a CAS table** — Dropdown and Radio Buttons inputs can read their options (value and label columns) from a loaded CAS table every time the app opens, with a preview in the builder; the typed options are the fallback when the table can't be read
- **Checkbox Group widget** — list (array) inputs can show a checkbox per option instead of comma-separated text, with the fewest and most options to tick
- **DataGrid Editor widget** — decision DataGrid inputs get an editor in the app: columns read from the decision (or set by the author), rows added and removed in place, filled from a CSV file with a column mapping, at most the decision's row limit or 1,000. Cells that do not fit their column are kept as typed and block the run instead of being rounded. DataGrid inputs used to have no usable widget in apps
- **Image widget** — a string result shown as an image when it holds base64 image data, a data URL or an https link, with the author's alternative text and a largest height; other text is shown as text
- **Bar Chart widget** — a list or DataGrid result as horizontal bars with labels and values written beside them, sortable, limited to the top N, with a **Show as table** view; for a DataGrid, the label and value columns are found on their own or set by the author
- **KPI Tile widget** — a numeric result as a large number with a unit, and optional bands (below a limit → a word such as *High* and a colour stripe); the word is always shown, so the band never depends on colour alone
- **Percent and Currency widgets** — a number entered with the % sign or a currency symbol beside it, sending the plain number (for a percentage, 12.5 % as `0.125` or as `12.5`, as the author sets), with the value sent shown under the field; for a result, the number shown as a percentage or an amount in the user's language
- **File Upload widget** — for a string input: pick or drop a file (image preview, name and size), and the app sends it base64-encoded, as plain base64 or a data URL. The encoded length is checked against the field's limit as soon as the file is picked, saying how far over it is, so an image no longer has to be shortened by hand. File types can be limited (images, PDF, text files or a list). Nothing is shrunk or converted
- **Checkbox widget** — for an on/off input it sends the same values as the Toggle Switch (`1` / `0`, or `Y` / `N` for a string, or the author's own); for a result it shows a ticked or empty box with *Yes* or *No*. A decision's **boolean** variables get it automatically: MAS takes them as `1` / `0` and rejects `true` and `"Y"`
- **Table widget** for outputs — a decision DataGrid as a table (the default for new DataGrid outputs, which used to show as unreadable text), or an array as one column

### Fixed

- **SAS Logon's sign-in approval answer is recognised as an ended session.** When SAS Viya answered a request with SAS Logon's JSON approval document (seen in the desktop app after the server restarted), the app took it for the data it asked for: a job's page failed with *This page could not be loaded* and lists could read it as empty. The app now renews the sign-in and retries, as it does for the SAS Logon page
- **A list answered with something that is not a list no longer reads as empty.** When SAS Viya was starting or going down, a service could answer a list request with a web page or an empty body; every list in the app took that as "no items". Test Coverage then showed 0 % with *Data collection (complete)* (no tests found, models missing) instead of saying the tests could not be read. Such an answer now fails the request with a message saying the service may be unavailable, so Test Coverage reports the collection as not collected

### Security

- **Dependencies updated for known vulnerabilities** (`npm audit fix`, no major versions): axios 1.21.1, react-router 7.18.7, Vite 7.3.8, and with them form-data, follow-redirects, @xmldom/xmldom, fflate and fast-uri. `npm audit --omit=dev` now finds nothing in the packages the app ships; what remains is in the build and lint tools (electron-builder 25, typescript-eslint 6), whose fixes need major upgrades planned after 3.1.0
- **CI audits the shipped packages**: `checks.yml` fails on a high or critical vulnerability in a dependency the app ships (`npm audit --omit=dev --audit-level=high`)
- esbuild's install script is approved in `package.json` (`allowScripts`), so `npm ci` no longer warns about it; a new esbuild version needs approving again

## [3.0.0] - 2026-11-19

Run SCR images on your own computer: the desktop app pulls a SAS Container Runtime image with Podman or Docker, runs it, and scores it like any other SCR endpoint. A preview, in the desktop app only. The web app and the Job Execution / Visual Analytics build get the new name, the header change and the paste fix below.

### Added

- **Run images locally (desktop, preview)** — on the SCR Endpoints page. Paste an image reference, set CPUs, memory and mode (single record or batch), and **Pull and run**. The container is published on 127.0.0.1 only, on a free port between 18100 and 18999, with no added privileges. Pulling and running, replacing a container with new settings, deleting it and starting a Podman machine are each confirmed in a dialog. **Open** saves a ready container as an SCR endpoint (*name (local)*) and opens its page
- **Podman or Docker** — found in their usual install locations and on the PATH; Podman is preferred. A stopped Podman machine can be started from the app. Engines on another computer, Windows containers and Docker Engine before 28.0 on Linux are not used
- **Registry sign-in stays with the engine** — the app never asks for, stores or passes on registry passwords. A refused pull shows the `podman login` / `docker login` command to run, and a corrected reference when the project name looks wrong
- **Images for another processor** — on an ARM computer the app tries the image's ARM variant first, and otherwise runs the x86-64 variant through the engine's emulator, with a notice and an **Emulated** badge. When the engine has no emulator, the app says what to install
- **Download progress** — a bar with the size, the current rate and the time left while an image is pulled. The size is the image's compressed layers less the ones the engine already has: Docker reads the manifest with its own sign-in, and for Podman the app reads it from the registry without signing in (public repositories only, no credentials sent). Bytes and rate come from the Podman machine's network counter, or this computer's on Linux. Docker on Windows and macOS shows finished layers only
- **Environment variables and folders** — up to 50 variables and 5 folders (read-only by default). A quick add lists the variables SAS documents for SAS Container Runtime and the Python and R model runtimes, with descriptions, defaults and caveats. System folders, your user folder as a whole, folders with keys or engine data, and the app's own data cannot be mounted. The app does not store variable values
- **Settings** — change a container's name, limits, mode, variables and folders. The container is replaced by a new one on the same address; if the new one does not start, the old one is started again
- **Local containers list** — state, image, processor type and digest, and address, with **Logs** (last 300 lines), **Stop** / **Start** and **Delete** (which also removes the container's saved SCR endpoint). Containers keep running when the app closes and are listed again on the next start
- **Resource use** — per running container: CPU against its limit, memory against its limit (with a warning at 90%), processes, and network and disk totals, read every 5 seconds while the card is open, with the last five minutes as a line. The card also shows the engine host's CPUs and memory, with a warning when the containers' memory limits add up to more than the host has

### Changed

- **The app is called SAS MAS Scorer everywhere** — the header shows the name alone, without the decorative icon and the two lines "SAS Micro Analytic Score / Module Scorer". The window and tab title, the version line in the sidebar, copied error details and the start-up error messages use the same name
- **Header** — the thin divider after Logout, which divided nothing, is gone

### Fixed

- **A paste that is too long is refused, not cut off** — a text input with a maximum length (from the module or endpoint signature) used to keep only the first characters of a longer paste, so a value cut short, such as a base64 image, was scored as if it were whole. The paste is now refused, with the length and the maximum under the field
- **Quitting the desktop app** — quitting waits at most a few seconds for settings to be saved and then exits, even when saving waits on the operating system. Engine commands still running end with the app; local containers keep running

### Notes

- SAS Container Runtime has no authentication: other programs on this computer can call a local container
- Docker Desktop needs a paid subscription for larger organisations; the app says so only when the engine is Docker Desktop (not for Docker through Colima, for example)
- Electron unit tests: `npm run test:electron`
- **Checks in CI** — a new workflow runs lint, the type-checks and the unit tests on Ubuntu and Windows for pushes to `main` and release branches and for pull requests. Release builds run it first and stop if it fails

## [2.14.0] - 2026-11-10

Desktop app security hardening. The desktop window no longer has direct network or local-file access, and the SAS Viya access token stays in the app's main process. The web app and the Job Execution / Visual Analytics build are unchanged.

### Security

- **Same-origin policy on in the desktop app** — the window used to run with web security off, so script in the page could read any local file whose path it knew and send it to any site. Web security is now on, and the packaged page has a Content-Security-Policy:
  - no network access of its own (`connect-src 'none'`);
  - scripts from the app's own files only;
  - no plugins, frames, workers or form posts.
- **Access token kept in the main process** — SAS Viya and SCR requests go through the main process, which adds the bearer token only to requests for the active connection's own server. The page can no longer read the token: `getAccessToken` is gone from the desktop bridge
- **SCR requests** from the desktop app never carry the Viya token or cookies. They cannot reach link-local or cloud-metadata addresses (`169.254.x.x`) or container-engine API ports (2375/2376)
- **Bridge calls are accepted only from the app's own page** in its main window
- **Links** — only `http(s)` links open in the browser. Other schemes (`file:`, `smb:`, custom protocol handlers) are no longer handed to the operating system, and the window cannot be navigated away from the app
- **Client secret kept in the main process** — the connection list the page receives says only whether a client secret is saved. When editing a connection, an empty Client Secret field keeps the saved one; **Remove the saved secret** clears it. Connection settings sent from the page are checked before they are saved
- **Tokens and client secrets encrypted with the operating system's key store** (Electron `safeStorage`):
  - Windows: DPAPI. macOS: Keychain. Linux: libsecret or KWallet.
  - Before 2.14 they were only obfuscated with a key that is public in this repository. Existing sign-ins are moved over on first start, without signing in again.
  - On Linux without a keyring, secrets are kept for the session only and not written to disk.
  - This protects against other users of the computer and offline disk access. On Windows and Linux it does not protect against other programs running as you.
- **Electron 45** (from 33, which no longer receives security fixes)
- **Electron fuses** set on the packaged app:
  - it cannot be started as plain Node (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect`);
  - it loads only its own `app.asar`, checked against the hash built into the executable;
  - its cookie store is encrypted.

### Notes

- **Going back to 2.13 after running 2.14** signs you out, and a saved client secret has to be entered again: 2.13 cannot read the encrypted entries
- Builds start from an empty `electron/dist`, so files from older builds no longer end up in the app
- The release workflow builds with Node 24 (Electron 45 needs Node 22.12 or later)

## [2.13.0] - 2026-11-04

SAS Container Runtime endpoints: score models and decisions deployed as SCR containers with nothing but the endpoint URL, see what kind of container it is, and find the SAS Viya content it was published from. Everything shown comes from what the endpoint itself answers over HTTP, or from SAS Viya's publish records; nothing is read from inside the container.

### Added

- **SCR Endpoints** — a page of its own, second in the navigation. Paste a score URL (`https://host/path/model_name`); the app reads the signature from `/apiMeta/api` before saving it. Endpoints are kept in this browser or desktop install only
- **What this endpoint is** — the runtime (SAS Container Runtime, SAS Python Runtime, or the Python model image Model Manager builds), single-record or batch mode (`SAS_SCR_REST_API_TYPE=BATCH`), inputs and outputs with types and string lengths, live/ready health, request and execution counts and memory from `/prometheus` where the image serves it, HTTP or HTTPS. After the first score, the step id in the response says whether it holds a model (`score`), a decision or rule set (`execute`) or a Python model (`scoreModel`).
- **Likely source in SAS Viya** — the endpoint's name is matched against SAS Viya's container publish records (by the image the publish built, then by publish name), and the candidate's current signature is compared with the endpoint's. Each candidate is labelled **Matched** (name and signature agree), **Likely** or **Weak**, with the reasons, the publish date, the image and a link to SAS Model Manager or SAS Intelligent Decisioning
- **Score one record** — the familiar input form; outputs in signature order, padded SAS strings trimmed, response JSON one click away, with the runtime's own elapsed time next to the round trip. A batch-mode container is sent a batch of one
- **Score a file** — a CSV is matched to the inputs by name. Columns the endpoint does not have are listed (SCR silently ignores unknown names and scores them as missing), inputs with no column are listed (Python images reject those rows), and values that are not numbers are reported by row. Rows with errors are held back, because on a batch-mode container one bad value fails every row in the request. Batch-mode containers get 200 rows per request, others one request per row, 4 at a time; results download as CSV
- **Build UI for SCR endpoints** — the endpoint page has a Build UI button. The UI App stores the score URL instead of a MAS module, is built from the endpoint's signature (every input is marked required for Python images, which reject a record that leaves one out), and scores the endpoint when run, in the builder's preview too. A failed Python score shows the error from its request log. UI App cards and the runner say **MAS** or **SCR**. Replace Module is not offered for SCR apps
- **Python request logs** — for Python images, the log of each request is read from `/query/{id}/log` and shown under the result, also when the score failed (for example the traceback of a missing Python package)

### Notes

- SAS Container Runtime sends no CORS headers. The desktop app reaches any endpoint; the web app and the Job Execution / Visual Analytics build reach endpoints served from the same host as the app (for example an SCR routed under the SAS Viya ingress), or behind a proxy that adds CORS headers
- Classic SCR serves no logs over HTTP (it writes them to the container's standard output); the app does not read container logs

## [2.12.0] - 2026-10-27

Close the testing loop: scenarios, tests and batch files now say whether results match what was expected, saved tests can be run and reloaded from the app, flows and trees can be searched and traced, and UI Apps follow changes to their module. Every result comes from a real MAS or SAS Intelligent Decisioning run or from the decision's own metadata; the app does not interpret DS2 or other code.

### Added

- **Scenarios check themselves** — Load Scenario replaces the form and keeps the scenario's expected outputs; after Execute, each output shows its expected value and **Matches**, **Differs** or **Not checked**, with the comparison rule one click away. **Run all scenarios** scores every scenario (or the ones your search shows) against the published module and lists how many match or differ, with **Go to first difference** and **Load and run**. A scenario with inputs the step does not have is reported as not run, with the names, instead of being scored without them
- **Run and reload SAS Intelligent Decisioning tests** — **Save as Test** can run the test straight away and shows its state, output table and row count (or the error lines of its log). **Load Test…** on the CAS Table tab lists the decision's CAS-table tests, with when each last ran, and selects the test's table and column mapping
- **Batch regression** — file and CAS runs can map optional **Expected outputs** columns (`expected_<output>`, `Output_<output>` or the output's own name are suggested, and each suggestion can be removed). Rows are marked Matches, Differs or Not checked; results add a **Mismatches** figure, a **Mismatched** filter and "expected …" under each differing value. The downloaded CSV adds `Expected_`, `Match_` and `Check` columns, so it can be uploaded again as a regression suite
- **Run history** — Single Execution keeps the last 20 runs of each step (time, inputs, outputs, latency) with **Restore inputs** and a two-run comparison that marks every changed input and output. The form is kept for each step while the browser tab is open, so leaving the score page or reloading no longer clears it. Nothing of this is sent anywhere, and logging out clears it
- **Score this decision** — a published decision's page has **Published to MAS as <module> — Score**, checked against MAS, and says when the flow was modified after publishing or the module is gone. Decision Flows gets a **MAS module** column (Published / Not published / Module removed), made with one lookup for the whole list. Test Coverage rows get a Score icon for decisions and a Segmentation Tree Explorer link for trees
- **Where is this variable used** — select a variable in the decision header, or a rule set's Reads/Writes, a mapping or an assignment in the side panel, to highlight the nodes whose rules or conditions read or write it and the nodes it is only mapped into or out of. This is lineage from the decision's metadata, not an execution trace: rule sets, branch conditions and assignments are read from the terms SAS Intelligent Decisioning records; code files, models and REST calls are shown by their mappings only, nodes without mappings are listed as "Not checked", and free-text expressions are not read. The Markdown export adds a **Variable Usage** table with the same caveat
- **Find node** — a search box above the diagram filters nodes by name, type, expression or sub-decision and takes you to the one you pick. The selected node has a clear ring and is centred when its details open, and Enter or Space on a focused node opens its details, as a click does
- **Find in tree** — search split variables, branch conditions and outcomes in the Segmentation Tree Explorer; matches are marked in the Outline and the Icicle and stepped through with **Previous / Next** ("Match 3 of 12"). The same stepper walks all paths, dead ends and failed paths in both directions (Enter / Shift+Enter, Alt+↓ / Alt+↑). A **Variables** summary lists each split variable with its number of splits, levels and cut points
- **Find path for a record** — paste a record's JSON (as Copy → Sample input gives it) or fill in a form, and the explorer predicts its path from the tree's branch conditions, showing per step the value and which branches matched. It is labelled as a prediction, not a SAS run, and stops with a reason at anything it cannot be sure of (expressions, type mismatches, case or blank differences, special missing values); **Show on the tree** selects the path
- **Tests on this tree** — lists the table tests and scenarios saved on the tree with the revision each is pinned to, shows a test's last results on the tree or runs it again, and flags result rows whose path is no longer in this revision
- **Tree scenarios run straight away** — saving one or more paths as scenarios (up to 25) can run them in SAS Intelligent Decisioning at once and compare each scenario's outputs with its expected values; the results appear in the dialog and on the tree, as for a table test. Until now the dialog only created the scenarios
- **Test health in Test Coverage** — expanded tests show their **Last run** (the state SAS recorded for the newest score execution, with its date) and whether the asset changed since the test (another revision now, or modified after the test was created). Covered assets roll up as Healthy / Failing / No finished run, a filter shows **Covered, but failing or changed since tests**, and both exports include it. "Completed" means the run finished, not that its expected values matched
- **Rerun a job** — a finished job submitted from SAS Job Execution or SAS Studio has **Rerun** and **Rerun with changes…** (edit the argument values first); the new job opens with its live log. Jobs submitted by other services (score executions, SAS Intelligent Decisioning, Model Studio) say why they are not offered
- **UI Apps follow module changes** — builder and runner compare the app's fields with the module's current step signature. The builder offers **Add to section…** for new parameters and **Remove orphaned fields**; the runner names the inputs sent as missing (null) and never sends fields the signature no longer lists. Each section has **+ Add field**, any field can be removed, and **Replace / Re-sync Module** can re-read the current module
- **UI App fields check before running** — fields can be marked Required and given a Max length (default: the size in the step signature); Number fields apply Min, Max and Step; Toggle can be chosen for integer and string inputs. Execute checks type, size, required, min and max and marks each problem under its field, so a value MAS would reject (a string longer than its declared size, a decimal for an integer) is caught before it is sent
- **Save without leaving the UI Builder** — **Save** keeps you editing and **Save & Run** opens the app; an "Unsaved changes" indicator, **Undo** (Ctrl+Z) for adding, removing, moving and remapping fields and sections, and a "Leave without saving?" prompt on Back, breadcrumb, sidebar and browser Back (and on reload in the browser). **Preview & Test Run** runs the published module with your unsaved layout

### Changed

- **UI App values are sent as their parameter type** — text stays text ("007" stays "007"), numbers are sent as numbers and array inputs as arrays; an untouched slider sends the value it shows
- **Flow pages say when something is missing** — if a sub-decision, rule set or REST API definition cannot be loaded, the page says so ("2 referenced objects could not be loaded") with **Retry** and marks those nodes "Unavailable". The Markdown export lists **Incomplete Sections** at the top and notes each affected section; a failed export shows an error instead of doing nothing

### Fixed

- **"Authentication required" while connected** — when SAS Viya turned a request away although the session still looked valid (an unexpired token that some services no longer accepted), the app gave up with "Authentication required. Please log in." and offered no way to sign in. It now shows the sign-in prompt and retries the request afterwards
- **Wide tables widened the whole page** — a table wider than the window (for example Test Coverage's assets) now scrolls inside its card instead of adding a horizontal scroll bar to the page

## [2.11.0] - 2026-10-26

Fast and at scale: pages you return to open from memory, long lists and job statistics load in parallel, batch runs show how they are going and recover from failures, and an expired session no longer leaves the app silently failing.

### Added

- **Find failed rows fast** — batch results can be filtered to All, Succeeded or Failed and sorted by row, status, any output or runtime. **Errors by message** groups failures ("10 × The step … was not found") with **Show these rows** and a jump to the first row with each error
- **Retry failed rows** — after a run, **Retry failed rows (N)** scores only the failed rows again and puts the new results in place. During a run, rows that fail with a temporary error (HTTP 429, 502, 503, 504 or a dropped connection) are retried automatically up to twice
- **See how a batch is going while it runs** — the progress card shows succeeded and failed rows, rows per second and the time left, plus the last error. If 20 rows in a row fail (an expired session, a removed module, a service outage) the run pauses and asks **Continue** or **Stop** instead of sending every remaining row into the same error
- **Stop a CAS table fetch** — Parallel (CAS Table) shows rows fetched of the total while it reads the table, and **Stop fetching** cancels it without scoring anything; large tables use less memory while they are read
- **Job log tools** — error and warning counts, Previous / Next through errors, a filter for errors and warnings only, and search across the whole log; a failed job opens at its first error, which is also shown in the job header
- **Job statistics for a period** — Job Monitoring counts the jobs of the last 24 hours, 7 days (default), 30 days or all, several pages at a time, and switching back to a period already counted is instant. The banner shows how far back the count has got
- **Session expiry prompt** — when the SAS Viya session ends (a 401, or the SAS Logon page answering in place of the service, which is how cookie sessions expire in the web and VA versions) the app shows one "Your session has expired" prompt. Sign in and what was waiting is retried; **Not now** shows Login in the header
- **Copy details on errors** — error messages from SAS Viya get a **Copy details** button that copies the HTTP status, SAS error code, request, time, app version and build, ready for an administrator or a support ticket
- **Cancel a coverage run** — Test Coverage has a **Cancel** button

### Changed

- **Pages you return to open from memory** — decision flows, sub-decisions, rule sets, REST API and treatment definitions, segmentation trees (about 1 MB each) and module details are kept for the session and refreshed quietly in the background. Re-opening a tree no longer downloads it again (5.1 s → 0.7 s for a 2,687-path tree); a version saved in SAS Intelligent Decisioning in the meantime replaces the old one on screen. Logging out, switching connection or importing rules clears the affected copies
- **Long lists load several pages at once** — Decision Flows, Segmentation Trees, Publishing, Test Coverage and CAS tables request a few pages in parallel once the total is known; rule sets are read 1,000 rules per request
- **Faster full flow diagram** — rule sets and REST definitions load while sub-decisions are still arriving, the diagram fits itself again after expanding (unless you have moved it), badges appear without re-laying out the graph, and diagrams with over 100 nodes draw only what is in view
- **Smaller, faster start** — the flow-diagram library loads only when a flow or tree is opened, and scoring, the UI builder, Rules Import, Test Coverage, Publishing and Connection Settings load when first opened (web entry 400 kB → 120 kB). The Job Execution / Visual Analytics version is compressed: 1.75 MB → 0.64 MB, so it is sent and started in about half the time (first request to SAS Viya after 1.2 s instead of 2.3 s), and it still runs where eval is blocked
- **Open Sans ships with the app** — no Google Fonts request and the right font on networks without internet access. The Job Execution / VA version gets it too (registered from script, because Job Execution's Content-Security-Policy blocks inlined fonts); until now it fell back to Arial there. The desktop app no longer flashes white on start
- **Job Monitoring recovers by itself** — after a failed request each section retries (5 s, 10 s, 30 s, then every minute) and resumes on success; coming back to the browser tab refreshes at once
- **Live logs catch up faster** — while a job runs only the visible tab (log or listing) is fetched, a long backlog is read straight through, and **Refresh now** keeps the lines already shown
- **Coverage runs survive navigation** — a running analysis keeps going when you leave Test Coverage and is shown again when you return; a re-run keeps the previous results on screen
- **Publishing Overview stays put on Refresh** — figures and the table, with its search, filters and page, stay on screen while the data reloads ("Refreshing…", then "Data as of 14:05")

## [2.10.0] - 2026-10-24

Nothing lost, nothing wrong: this release fixes the places where the app silently dropped work or scored, saved or counted the wrong thing, and makes lists and pages remember where you were.

### Added

- **Choose how each batch input gets its value** — in Parallel (File Upload) and Parallel (CAS Table), each input can take a column, **Send as missing (null)** or a **constant**, so a file or CAS table no longer needs every input as a column. A summary ("5 mapped, 2 missing, 1 constant") and a **Send unset inputs as missing** button make dozens of optional inputs quick to handle; Run waits until every input has a choice. A CAS setup with a constant cannot be saved as a SID test (SID has no constant mapping for table tests); one with missing inputs can
- **Unreadable values flagged before scoring** — the file mapping shows, per input, how many values cannot be read as the input's type, with examples and the first row ("2 values in column clage can't be read as decimal (e.g. "N/A", "12abc"; first in row 3). They are sent as missing (null), not 0."). A CAS run pauses with the same list before scoring, and character columns mapped to numeric inputs are flagged
- **Drag and drop for File Upload** — drop a CSV, TSV, JSON/JSONL, Excel or Parquet file onto the upload area, as the User Guide describes; the file picker remains the keyboard route
- **Rules Import links to what you imported** — each imported rule set shows its new revision, an **Open in SAS Intelligent Decisioning** link and its rule chain on demand (**Show rules**)
- **Test Coverage reports its gaps** — a collection that could not be read (403/404/error) or was cut off is listed in a warning, in a **Data collection** table and in the Markdown export, and a failed type shows as "not collected". If the tests themselves cannot be read, coverage shows n/a instead of 0%
- **Segmentation tree test runs explain failures** — a failed run shows the error lines from its SAS log (SID records no error message for these runs), with the full log, a download and links to the log and the tree
- **Copy instead of download where an embed blocks downloads** — inside SAS Visual Analytics the app can run in a frame that blocks downloads. Every export (batch results CSV, coverage CSV/Markdown, flow Markdown, path CSV, job log and code, Rules Import files, the Schema → Code .py, UI App export) now goes through one helper that offers **Copy contents** when the download is blocked or may have been, instead of doing nothing

### Changed

- **Lists remember where you were** — search, filters, sort and page on Modules, Decision Flows, Segmentation Trees, Test Coverage and Job history are kept in the link, so Back, a reload and a shared link show the same view; the sidebar entry starts a fresh list. The open job detail tab is kept the same way. Going back to Decision Flows or Segmentation Trees no longer reloads the whole list, and each view now has its own browser tab title
- **Switching execution mode keeps your work** — the uploaded file, delimiter, sheet, column mapping, selected CAS table, the single-run result and each mode's batch results are kept when you switch tabs; clicking the active tab no longer clears anything
- **Missing and unreadable values are sent as missing, not 0** — SAS missing values (`.`, `.A`–`.Z`, `._`), empty cells and values such as `N/A` or `1,5` are now sent as null instead of 0. Excel/Parquet dates are sent as SAS date/datetime numbers to numeric inputs and as ISO text to string inputs
- **Test Coverage: "covered" means a live test** — trashed score definitions no longer count, tests and scenarios are recognised only by their SID properties (`test`, `inputData.type`), no longer by "test" or "scenario" in the name, and publishing validations are never counted. The page says how many tests and scenarios were counted
- **Schema → Code: generated code always matches the mapping** — the Python is regenerated from every edit, so the code, the signature and the `execute()` parameter cannot drift apart. Python keywords, duplicate names and names the generated code uses are flagged in place and block Generate and Save; DS2 reserved words show a warning
- **Segmentation tree test results stay** — a finished table test is shown on the tree immediately, however the dialog is closed, and is kept for the browser session for that tree revision; dismissing the banner hides the results and **Show last test results** brings them back
- **Rules Import refreshes the server checks after an import**, so CREATE/UPDATE labels and the update acknowledgement are right on a re-import
- **Desktop app: faster API calls** — connection details and tokens are kept in memory (still encrypted on disk) instead of decrypting the settings file on every request, which capped batch and CAS-table scoring speed
- **Desktop app: silent session renewal** — when the stored session has expired, the app renews it at startup with the saved refresh token and shows "Connecting…" instead of "Not connected" and the login window. A network outage at startup no longer discards the saved session
- **Sidebar starts collapsed** — the navigation opens as the icon rail by default; once you expand or collapse it, that choice is remembered. The collapse control is now a compact double-arrow button beside the version number, labelled **Collapse** / **Expand** on hover or focus, instead of a full-width "Collapse" row above it. Expanding or collapsing no longer makes the menu jump: labels stay on one line while the width animates
- **Not-found pages** — a missing UI App, an app that is not in your library and a module that cannot be loaded now show a proper message with a way back, instead of unstyled text

### Fixed

- **Batch scoring turned SAS missing values into 0** — CAS returns every missing numeric as `.`, and the app scored those as 0; unreadable file values (`N/A`, `1,5`) were scored as 0 as well
- **Save as Scenario saved inputs that did not produce the result** — a scenario now stores the inputs sent with the run. If inputs change after a run, the results are marked "Inputs changed since this run" and Save as Scenario waits for a re-run; a failed re-run keeps the previous result dimmed and labelled
- **Wrong model version for similarly named models** — the published-model lookup now matches the module name exactly (the service's `contains()` matches substrings and ignores case), so a model no longer shows the version, Model Manager link or CSV version of a model published later under a longer name; names with an apostrophe no longer lose their version
- **Job Monitoring mixed servers** — switching connection or logging out and back in now clears the previous server's job counts, instead of adding the new server's jobs to the old totals
- **The sidebar's Details and Execute Score items did nothing** — Details opens the current module; Execute Score returns to the step last scored in it, or moves to the module's Steps list when none has been scored yet
- **Shared UI App links showed a broken Edit button** in the default (below) and inline layouts; they now show **Save to My UI Apps** in every layout, and opening the editor for an app that is not in your library explains how to save a copy
- **Schema → Code: one missing JSON field voided every other variable** — absent fields now default one at a time, `parse_success` stays 1 and `parse_status` lists the absent paths (`OK; absent: …`). A JSON number written with a decimal point (`100.00`) is inferred as Decimal, so a later 99.5 is no longer truncated
- **Opening a step could land on the module page instead** — coming from UI Apps (or the UI Builder) to a module's step, the score page briefly saw no steps and redirected to the module; it now waits for that module's steps
- **Very large batch runs could fail at the end** — run statistics no longer overflow the call stack, and the progress card always closes
- **Save dialogs could crash the scoring page where browser storage is blocked** — Save as Scenario, Save Batch Scenarios and Save as Test now work without stored preferences

## [2.9.0] - 2026-10-19

### Added

- **Segmentation Tree Explorer** — a new **Segmentation Trees** page for navigating trees too large for SAS Intelligent Decisioning's canvas. It was built against a 2,687-path, 801-outcome strategy tree, which it indexes in under a quarter of a second
  - **Four views of the tree** — **Split** shows one split at a time, its branches in the order SID tests them (first match wins), each with where it leads and how many paths and distinct outcomes lie below it; **Outline** shows the whole tree as an expandable, keyboard-navigable list; **Diagram** draws it left to right with the selected path highlighted and line width showing how many paths run through each branch; **Icicle** shows the whole tree's shape (one row per level, block width = share of paths), zooms on click, and can shade by the share of paths assigning an output value (e.g. `ScenarioGroup`) or by dead ends and test results. Large trees open collapsed — the top levels until about 150 (Outline) or 40 (Diagram) branches show, deeper parts behind **+ N paths** handles — and selecting anything opens the tree up to it
  - **Breadcrumb navigation** — the path from the top of the tree to the current node; click a step to jump back to it, or use its **▾** menu to switch to a sibling branch at that level. The position is part of the address (`?at=…`), so links open the same node and Back walks back through the jumps
  - **Outcome index** — every outcome with its output values and path count; search, group by an output variable, and filter to outcomes with failed or unreachable paths. An outcome reached by several paths lists them, with the conditions all paths share shown once and only the differences under each path
  - **Path panel** — the conditions that lead to the selected node, **merged** into one condition per variable (`17 ≤ SCScore01Risk < 600`) or as **raw** SID steps, plus the outcome and the values it assigns
  - **Copy** a path as one line of text, a SAS `WHERE`/DS2 condition, a Markdown table, a sample input record (JSON) or a link to the node
  - **Dead-end branches explained** — branches no record can reach (typically a variable tested twice on one path with contradictory ranges, e.g. `< 22` at step 5 and `>= 22` at step 16) are found on load. A banner explains them with an example from the tree and lists each one with the conflicting steps; the path panel says why the path is unreachable, links to the conflicting splits, and says how to fix it in SAS Intelligent Decisioning
  - **Export paths (CSV)** — one row per path with one column per variable, the outcome, its outputs and reachability: the strategy table rebuilt from the tree
- **Test segmentation tree paths in SID** — for one path, an outcome, any subtree or the whole tree, a dialog generates one record per path (inputs that take the path, the outcome's outputs as expected values). Rows can be edited, added and deleted, then saved as **one SID scenario per selected row** or as **one table-based test**: the rows are uploaded to a CAS table in a caslib you pick and a test is created on the tree. The table test can run straight away; the app reads its output table, compares every row with its expected values, and overlays the result on the tree — passed/failed counts on every branch, a **Next failed path** banner, and expected vs actual values in the path panel. Verified against the 2,687-path tree: all 2,683 reachable paths' generated records produced their expected outcome in SID
- **Menu button** — a shared, keyboard-operable menu (arrow keys, Home/End, Escape) used by the explorer's Copy and branch menus

### Changed

- **View Flows** — the segmentation tree side panel no longer renders the whole tree as nested cards (thousands of them for a large tree); it shows the tree's size and an **Open in Segmentation Tree Explorer** button

### Fixed

- **First call to a service could fail with "Authentication success, retry original request."** — Viya answers the first cookie-authenticated request a browser session makes to some services this way; the API client now retries such a request once instead of surfacing it as an error (seen in the Job Execution build when creating a test)

## [2.8.0] - 2026-09-15

This release folds in the results of a full performance and accessibility review of the app — 232 verified findings across every page — and makes **WCAG 2.1 AA** a shipping requirement. Every screen was reworked for keyboard use, screen readers and contrast; the data layer was audited for silently truncated lists; and the shared design system now owns the components each page had been re-implementing on its own.

### Added

- **Rule sets in View Flows show the rule chain** — a rule set is an ordered *if / else if / else* chain, and the diagram, side panel and Markdown export now show it that way instead of a flat list. Rules appear in execution order with `IF` / `ELSE IF` / `ELSE` / `OR` leads, conditions joined by `AND`, actions under `THEN`, and each condition or action carries its kind (Comparison, Expression, Lookup, Assignment, Lookup value, Advanced list) and the lookup table or advanced list it reads. The rule set node shows its rule count and type (`assignment` / `filtering`); a rule set the service reports as invalid — a missing lookup table, for example — gets a warning badge on the node and the service's message in the panel and export. Each rule set also lists the decision variables it reads and writes. The export gains **Rule Sets** and **Lookup Tables & Lists** tables alongside the External Endpoints table from 2.7.0
- **Publishing Overview shows progress while it loads** — a live count of destinations and deployed items as they arrive, instead of a bare spinner and three zeros
- **Collapsible sidebar** — a control at the bottom of the sidebar folds it to an icon rail and back; default expanded, remembered per browser. Labels stay available as tooltips and to screen readers
- **Narrow layouts** — below 768px (Visual Analytics objects, Job Execution embeds, small windows) the sidebar becomes a drawer behind a header toggle, tables scroll inside their cards, and toolbars wrap
- **Keyboard and screen-reader support across the app** — file pickers (Parallel › File Upload, Rules Import) reachable by keyboard; clickable table rows, sort headers and UI Builder field rows are real buttons; every dialog closes on Escape, traps Tab and returns focus to what opened it; every form control, grid cell and icon button has an accessible name; focus is visible on every control; rule and log severities are no longer conveyed by colour alone; animation stops under the OS "reduce motion" setting
- **Recoverable page loads** — if a page's code fails to download (web build), a message with **Try again** replaces the blank screen

### Fixed

- **Lists were silently cut short.** SAS Viya collections default to ten items, and several calls never asked for more or stopped paging when a service capped the page below what was requested. Rule sets with more than ten rules showed "Rules (10)" in View Flows; reference-data modules showed ten entries as the total; modules with more than twenty steps hid the rest; the coverage, job history, decision, scenario and CAS lists had the same latent bug. One shared paginator now walks every collection to the end, using the page size the service echoes back
- **View Flows dropped the operand from every condition and action** — `DEBTINC < 43`, `DELINQ = 0` rendered as `<43, 0`; `loan_bin = 1` as `1`; a lookup condition showed only the term with no sign of the table it reads
- **"Score full table" could score a subset while reporting the full count** — CAS rows were requested in one un-paged call; they are now fetched page by page with progress on the button
- **Publishing Overview took ~16 seconds to load** — five sequential requests at ~3.5 s each; the service accepts a larger page, and all deployed items now arrive in one request of about 2 s
- **Batch scoring rebuilt and re-sorted the whole results array after every row**, and kept sending requests after you navigated away; the results are assembled once, and leaving the page aborts the batch
- **Rules Import revalidated the entire file on every keystroke** — unchanged rows are now cached, so editing a 2,000-row file has no lag and the import gate updates instantly
- **Job logs grew the page without limit** — the viewer windows what it renders; Copy and Download still return the full log
- **Coverage and Publishing rendered every row at once and re-sorted on every keystroke** — both paginate, and search is debounced
- **Styles were silently dropped** — 83 references to 24 CSS variables that were never defined; the folder you picked in the Save dialogs had no highlight, one control had no padding, and several screens rendered an off-brand palette through fallbacks. All rewritten onto real tokens
- **Stale responses could win** — switching CAS tables, folders, modules or jobs quickly could apply the earlier response to the later selection; guarded everywhere
- **Input/output direction badges were colour-inverted** between View Flows and the UI Builder
- **Modules were fetched twice on login**, and opening a module by deep link loaded its steps only after the module arrived; both fixed
- **Contrast** — badge text, secondary text, boolean outputs, the decision badge in UI Runner, the schema type chips and the header status line on light environment colours all failed AA; the palette's status and gray tokens were darkened to verified values, so every badge and alert passes in one place

### Changed

- **Design system** — Modal, IconButton, EmptyState, SearchInput, StepNav, Pagination, ProgressBar, stat cards, a compact table variant, direction badges and deep links are shared components now; the per-page copies (17 badge styles, 13 hand-styled tables, 9 modal implementations, 16 empty states) are gone
- **Batch Results** page sizes are 100 / 500 (the "All" option is gone), and the datagrid viewer pages at 200 rows instead of "Show all"
- **Web build loads faster** — route-level code splitting takes the entry bundle from 944 kB to 370 kB; View Flows, Job Monitoring and Schema → Code load on first use. The Job Execution build is unchanged (one inlined file)
- **Type sizes** in Job Monitoring, Publishing and the UI Builder moved from `rem` values (which landed off the 14px base) onto the token scale
- The Electron connection dialog uses the shared Modal, its delete confirmation is the red **danger** button, and environment colour swatches are native radio buttons

## [2.7.0] - 2026-08-31

### Added

- **REST API definitions in View Flows** — decision steps that call a REST API definition used to render as anonymous custom nodes, hiding the most interesting thing about them. They are now a node type of their own:
  - The diagram shows a **REST API** node with the HTTP method and the endpoint host
  - The node details panel shows the endpoint with its `{placeholders}` highlighted and mapped to the decision variables that feed them, the authorization type, query parameters, request and response headers, the request body, the definition signature, revision and lock state, and a deep link into SAS Intelligent Decisioning
  - The Markdown export gains a section per REST API node plus an **External Endpoints** table listing every outbound call the decision makes — node, method, endpoint, authorization type and definition version
- **Clear ID columns** in Rules Import — one click blanks `ruleset_id` and `rule_id` across the file, which is what a CSV exported from another environment needs before it will import. The button shows how many rows still carry an id and is disabled once both columns are empty

### Fixed

- **Rules Import rejected valid exports** — the validation was checked against a 299-rule-set export taken from a live environment, and raised roughly 1,000 blocking errors on rows the service itself had produced:
  - Rows whose expression stands on its own — free-form conditions (`sum(a,b) > 5000`), advanced actions (`DATAGRID_TOPN(...)`) and `ACTIONADVANCEDLIST` — no longer require a data type or term. 39% of the rows in that export have this shape
  - `or` is accepted as a `conditional`, and `ACTIONADVANCEDLIST` as an `expression_type`
  - A blank `folder_path` is a warning instead of an error, and the server checks match such rule sets by name instead of reporting a missing folder
  - Expressions longer than 4,000 characters warn instead of erroring — that limit comes from the `%DCM_IMPORT_RULESET` informat, not from the import service, which accepts far longer values
  - The one-data-type-per-term rule is scoped to a rule set rather than the whole file, since each rule set has its own signature

### Changed

- Rules Import expression cells use a resizable multi-line editor — 14% of the rows in a real export contain expressions that span several lines

## [2.6.0] - 2026-08-20

### Added

- **Business Rules Import** — new primary navigation page that imports SAS Intelligent Decisioning rule sets from CSV files (the `%DCM_IMPORT_RULESET` / rule-export format) through the businessRules REST API, as a four-step wizard (Upload → Review & Fix → Server Checks → Import), available in all three build targets
  - Client-side pre-flight validation with per-cell highlighting: required values and length limits, term naming (≤32 characters, legal SAS name, no DS2 reserved words), value domains (conditional, rule-fired flag, data types, expression types), rule structure (contiguous rule/expression numbering, first rule must be IF, ELSE rules cannot have conditions), expression sanity (balanced quotes/parentheses, string-literal quoting), and cross-file consistency (one data type per term)
  - Editable grid with error/warning/info tooltips, an issues-only filter, **Next error** navigation that scrolls to and focuses the offending cell, **Auto-fix formatting** for normalizable issues, pagination for large files, and **Download corrected CSV**
  - Server checks classify each rule set as **CREATE** or **UPDATE** (existing revision shown), flag missing SAS Content folders (created automatically by the service), and detect **ruleset_id conflicts** in files exported from another environment — with a one-click **Clear conflicting IDs** fix so the import updates the existing rule set by name + folder instead of being rejected
  - Import confirmation dialog with per-rule-set CREATE/UPDATE badges and an explicit acknowledgment when existing rule sets will be updated
  - Full multipart response handling: accepted and rejected rule sets with the server's reasons mapped back onto the grid rows (including the HTTP 400 rejection response), **rejected-only retry** that never re-sends accepted rule sets, and downloads of the rejected rows and the raw server response
- **Environment colors for connections** (desktop app) — each saved connection can be given a color (presets or a custom picker) that tints the application header, so users can tell at a glance which environment they are connected to; editing the active connection recolors the app immediately. The default remains the SAS brand blue
- **Self-signed certificate guidance** — a failed login now opens an explanatory dialog instead of failing silently; certificate errors get step-by-step instructions (enable **Skip SSL certificate verification** on the connection profile) and a shortcut into Connection Settings. Covers every Login entry point in the app

### Fixed

- **Mojibake in the Job Execution build** — non-ASCII characters in the single-file build (e.g. the arrow in "Schema → Code") rendered as garbled text ("Schema â Code") because the base64-decoded script bytes were not interpreted as UTF-8; the loader now decodes them with `TextDecoder`

### Changed

- New default header color **#0766D1** (SAS brand blue) with an updated logo mark; header buttons keep readable contrast on any environment color
- The version number in the sidebar is injected from `package.json` at build time instead of being hardcoded
- Score page decluttered — the **Step Information** and **Output Signature** cards were removed (the same information is on the module details page and in the scoring results)
- Connections dialog polish: spacing for the **Add Connection** button, and **Escape** closes the dialog

## [2.5.0] - 2026-08-05

### Added

- **DataGrid input editor** — decision datagrid inputs get a real editor instead of a raw JSON text field. The app reads the decision's signature (via the module's `sourceURI`): when the datagrid declares its columns (`dataGridExtension`), the editor locks column names and types and gives each cell a type-appropriate input (number fields, date/datetime pickers, true/false dropdowns); when it declares a row cap (`dataGridMaxRowCount`), the editor shows it and refuses to add rows beyond it with an explanation. Datagrids without declared columns fall back to a free-form editor where the user defines columns and types (string / decimal / integer / date / datetime / boolean). The editor opens with a first empty row ready to fill in
- **DataGrid results viewer** — in batch results, a datagrid output cell now shows a **DataGrid(rows × columns)** link that opens the grid in a modal (sticky headers, Copy JSON) instead of flooding the table
- **Application icon** — the app now ships an icon: browser favicon, Electron window/taskbar icon, and installer icons for all three platforms (auto-generated by electron-builder from `public/icon.png`)

### Fixed

- **CAS table Row Limit was ignored** — scoring a CAS table always fetched the default 1,000 rows regardless of the Row Limit the user entered (a stale memoized callback captured the initial value). The limit now takes effect, and fetched rows are additionally capped client-side
- **Datagrid values displayed as `[object Object]`** — batch result cells and the CSV export rendered datagrids and other structured values with JavaScript's default string coercion. Structured values now render properly (and export as JSON)
- **Datagrid inputs were rejected by MAS (400 Bad Request)** — MAS requires a datagrid input value as native JSON, not a JSON-encoded string. All paths now send the native structure: the grid editor, loaded scenarios (stored mappings are parsed back), and file/CAS batch rows (a cell containing serialized datagrid JSON is parsed automatically before scoring)

### Changed

- License notice scoped: the application icon (`public/icon.png`) is owned by SAS and not released under the open source license; everything else remains Apache 2.0

## [2.4.0] - 2026-06-02

### Added

- **Schema → Code** page — a new primary navigation entry that turns a sample JSON or XML payload into a Python `execute()` function for SAS Intelligent Decisioning, then saves it to SAS Viya
  - Paste or upload a JSON/XML sample; the parser auto-detects the format, flattens the structure, infers SAS ID data types (Character / Integer / Decimal / Boolean / Date / Datetime), and turns repeating elements into **DataGrid** columns
  - **Variable Mapping** step shows every detected variable with its source path, generated SAS name (validated to ≤32 chars and a legal SAS identifier), inferred type (editable), an editable storage **Length** for string-like types, and a sample value; rows can be renamed, retyped, or removed before generating code
  - **Python Output** step renders the generated `execute()` with Prism syntax highlighting and a line-number gutter, plus **Copy to clipboard** and **Download .py**
  - **Save to SAS Viya** dialog with two modes:
    - **Create new** — uploads the code to the Files service (`POST /files/files`), then creates the code file (`POST /decisions/codeFiles?parentFolderUri={folder}`, `type: decisionPythonFile`) referencing it via `fileUri`, with the description and the typed signature, in a folder chosen via the content browser
    - **Update existing** — browse the content tree to pick an existing code file, then upload the new code (`POST /files/files`) and create a new **revision** (`POST /decisions/codeFiles/{id}/revisions?revisionType={minor|major}&fromRevisionUri={current revision}`) referencing the new file plus the signature. The revision is what carries new code content, since `updateCodeFile` only edits metadata; `fromRevisionUri` links the new revision to the current one for lineage
    - On success, the dialog shows an **Open in SAS Intelligent Decisioning** deep link straight to the saved code file
    - Optional **"Also create a test scenario"** checkbox — creates a Scenario score definition (`POST /scoreDefinitions/definitions`) targeting the new code file's revision, with the pasted example used as the static `input_string` value and a description of *"Auto-generated from the example schema"*, so there's a ready-to-run first test. Pick the CAS output server/caslib (reusing the existing CAS pickers) and the scenario folder (defaults to the code file's folder)
    - The full variable **signature** is sent with the create/revision request — every input/output term with its SID `dataType` (`string`/`integer`/`decimal`/`date`/`datetime`; booleans map to `integer` since the generated Python emits 1/0) and the editable string lengths. DataGrid outputs are declared as `string` (Character) at the maximum length (32672), because a Python code node returns a DataGrid as a serialized JSON string rather than a native grid (see the DataGrid guidance below)
  - **Default unset variables to missing values** — a checkbox on the **Python Output** step that initializes unset or unparsed output variables to a SAS **missing value** (Python `None`) instead of `0` / empty string. Off by default, preserving the original behavior. Variables are type-annotated in the generated code so the inferred SID signature stays correct either way
  - **DataGrid output guidance** — a Python code node cannot output a DataGrid directly into SAS Intelligent Decisioning, so DataGrid outputs are emitted as a serialized JSON string in a max-length Character variable. The **Python Output** step now shows a per-variable note explaining this, with a copy-ready `dataGrid_create(<grid>, <string>)` statement to convert the string back into a real DataGrid downstream (via a **Rule Set** or **Variable Assignment** node), plus a warning to size the Character length so the JSON isn't truncated
- **Self-contained UI App share links** — UI Apps can now be shared with anyone, not just on the browser where they were created. The new **Share** button in the builder toolbar opens a Share dialog that embeds the *entire* app definition into the URL (base64url-encoded in a `def` query parameter), so the recipient needs nothing in their own local storage
  - Choose **Standalone** (form only, no app chrome) or **Within MAS Scorer** (full application chrome) for how the shared link opens — selectable in the dialog and carried by the existing `standalone=true` URL flag
  - **Full link (this server)** — a complete URL rooted at the current deployment's origin, for sharing within the same deployment
  - **Portable code (any target)** — just the hash suffix (`#/ui-apps/{id}?def=...&standalone=true`). Because all three delivery targets (Electron desktop, SAS Job Execution / JobDefinition, and the Webserver build) use hash-based routing, the same suffix can be pasted onto the end of *any* target's URL and resolves identically — e.g. build an app in the desktop app, then paste the code onto a Job Execution URL
  - **Save to My UI Apps** — when an app is opened from a shared link, the runner replaces **Edit** with a save action that imports the embedded definition into the recipient's own library (with a fresh ID) so they can keep and edit it
  - The standalone toggle in the runner now preserves the embedded `def` token, so switching in and out of standalone mode keeps a shared link self-contained

### Changed

- **Top header navigation** — removed the redundant **Modules** link from the top header bar; all page navigation now happens through the sidebar
- **Header help icon** — the **?** icon in the header now opens the project **User Guide** (`USER-GUIDE.md` on GitHub) instead of the MAS REST API documentation
- **Developer tooling** — added an ESLint configuration (`.eslintrc.cjs`, with TypeScript and React Hooks rules) so `npm run lint` runs cleanly, and fixed the issues it surfaced: unsafe `return`s inside `finally` blocks in the Job Monitoring / Job Detail hooks (rewritten as guarded state updates, so loading flags settle correctly) and a redundant `try/catch` in the steps API

### Fixed

- **Decimal input truncation** — decimal fields in the scoring form and the **Number** UI App widget no longer drop the decimal portion while typing. They previously re-parsed the value to a number on every keystroke and fed it back as the input text, so typing `3.0` collapsed to `3` (the `.` / `0` vanished) and a comma was rejected outright. A new shared `DecimalInput` keeps the exact text the user types (`3.`, `3.0`, `3,02`), accepts both `.` and `,` as the decimal separator, and emits the parsed number to the form
- **UI App field help tooltips** — the **?** help icon next to a field now reliably shows the field's description on hover (and on keyboard focus). It previously relied on the browser's native `title` attribute, which was slow and often suppressed on the small icon; it now uses a styled tooltip that appears instantly, wraps long text, and is keyboard-accessible

## [2.3.0] - 2026-05-11

### Added

- **Job Monitoring** page — new primary navigation entry for tracking SAS Viya Job Execution jobs in real time
  - KPI cards (Total Jobs, Active, Completed, Failed/Other, Avg Runtime) populated by walking `/jobExecution/jobs` page-by-page and bucketing each item locally — the unreliable envelope `count` is never trusted
  - Running panel with one card per active job, pulsing state badge, and a live elapsed timer that ticks every second; auto-refreshes every 5 s
  - History table covering every finished job with debounced server-side search, state filter chips (All / Completed / Failed / Canceled / Timed Out), 50-per-page pagination, and click-to-detail rows with hover underline and a right-edge chevron
  - Per-job detail page at `/jobs/:id` with **Log**, **Listing**, **Code**, and **Parameters** tabs
    - **Log** live-tails via the Compute API while the job runs (3 s polling, drains up to 5 pages per tick), then switches to the saved `.log.txt` file when terminal. Per-line colour coding by type (error / warning / note / source / title / fatal / message / byline / footnote / highlighted) with tinted backgrounds and coloured left borders. The file-format `<type>: <line>` prefix is parsed off before display
    - **Listing** handles the matching `/listing` endpoint and `.lst` file with a `title > highlighted > normal` font-size hierarchy
    - **Code** renders `jobDefinition.code` via Prism with a line-number gutter (display-only)
    - **Parameters** lists declared parameters next to submitted arguments with **overridden** / **extra** tags
  - **Copy** to clipboard + **Download** controls on each tab — `<JobName>-<8charId>.log` from the Log tab, `.lst` from Listing, `<JobName>.sas` from Code (line numbers excluded from the download)
  - **Cancel Job** (red button, double-confirm modal) for any non-terminal job. Issues `PUT /jobExecution/jobs/<id>/state` with body `canceled` *first*, then `DELETE /compute/sessions/<sessionId>` (best-effort, swallows 404s / missing sessions). Order matters: deleting the session first races with Job Execution flipping the state to `failed`, after which the field becomes immutable. Cache is updated locally so the monitoring page counts stay in sync without a re-walk
  - **Delete Job** (red button, double-confirm modal) for any terminal job. Issues `DELETE /jobExecution/jobs/<id>` (removing the record, log, listing, and result files), drops the entry from the in-memory cache, and navigates back to the Job Monitoring overview
  - Incremental refresh — an in-memory `jobsById` map persists across navigations within the session, so clicking Refresh walks pages from the top and stops on the first full page of unchanged jobs (typically a single HTTP call)
  - Per-section error backoff: when a fetch fails, that section's polling pauses until manual retry; the page shows a single "Auto-refresh paused due to errors from SAS Viya — Retry" banner
  - Shared 5xx response-interceptor handling — 502 / 503 / 504 now surface as "SAS Viya service is temporarily unavailable" instead of falling through to a generic error
- **Per-destination deployment count badges** on the Publishing Overview page — each destination card now shows badges next to its name indicating how many models and decisions are deployed there (e.g., "3 models", "1 decision"). Destinations with no deployed content show a "0" badge. Counts are derived from the same deduplicated completed-publish list as the summary cards

## [2.2.0] - 2026-05-05

### Added

- **Publishing Overview** page — new primary navigation entry providing a cross-environment view of published models and decisions
  - Summary cards showing total publishing destinations, models deployed, and decisions deployed (counts derived from the deduplicated completed-publish list)
  - Destinations panel listing every publishing destination with name, type badge, description, and a collapsible block of type-specific details (CAS server/library/table, SingleStore host/port/schema, Git repo URL/branch/folder, private Docker base repo/kube URL, ESP target container, MAS, etc.)
  - Searchable and filterable table of completed publishes with filters for Kind (Model/Decision), Destination, and Code Type plus debounced free-text search
  - Dedup logic — for any `destinationName + publishName` pair, only the most recent `creationTimeStamp` is retained
  - Icon-based row actions: "View Flow Diagram" (in-app flow viewer for decisions), "Open in SAS Model Manager / Intelligent Decisioning" (deeplink), and "Execute Score" (in-app scoring for MAS-deployed items)
- **Multi-format batch file upload** — parallel scoring now accepts TSV, JSON/JSONL, Excel (`.xlsx`), and Parquet files in addition to CSV
  - TSV / tab-delimited files (`.tsv`, `.tab`)
  - JSON arrays and JSON Lines (`.json`, `.jsonl`, `.ndjson`) — headers inferred from the union of keys across the first 100 records
  - Excel workbooks (`.xlsx`) with multi-sheet support — a sheet picker appears when the workbook has more than one sheet
  - Parquet files (`.parquet`) with native type preservation (no string-to-number coercion guesswork)
- **Format badge** shown next to the uploaded file name indicating which parser was used
- **File format adapter architecture** (`src/utils/fileFormats/`) — adapters implement a common interface so new formats can be added without changing the scoring, mapping, or result pipeline
- **Lazy-loaded parsers** — Excel (`read-excel-file`) and Parquet (`hyparquet`) libraries are loaded on demand, keeping the main bundle size unchanged
- **Custom delimiter override** for CSV / TSV uploads — pick a preset (Comma, Tab, Semicolon, Pipe) or type any character in the free-text field to re-parse the file. Useful for European-locale CSVs that use `;` or for pipe-delimited exports

### Changed

- **"Parallel (CSV Upload)" renamed to "Parallel (File Upload)"** in the scoring panel mode toggle to reflect the broader format support
- `CsvUpload` component renamed to `FileUpload`
- Column auto-mapping, data preview, parallel dispatch, and result export behave identically across all supported formats
- **Session-level caching for Publishing Overview and Test Coverage** — navigating away from either page and returning no longer triggers a refetch or re-run. Data persists in memory for the session; the explicit Refresh / Re-run Analysis buttons still force a fresh fetch, and caches are cleared automatically on logout

## [2.1.0] - 2026-04-14

### Added

- **Parallel scoring from CAS tables** — browse CAS servers, caslibs, and tables, map columns to step inputs, and score with configurable row limits (default 1,000) and concurrency controls
  - Server → Caslib → Table browser with filtering (tables with 0 rows hidden)
  - Column-to-parameter mapping with auto-match
  - 5-row data preview from the selected table
  - Editable row limit with option to score the full table
- **Save as Test** for CAS table scoring — save the CAS table and column mapping setup as a Test (score definition) back to SAS Intelligent Decisioning
  - Maps input parameters to CAS table columns using `datasource` mapping type
  - Configurable name, description, SAS Content folder, and CAS output library
  - Column mapping summary displayed in the save dialog for review
- **Stop batch scoring** — abort button for both CSV and CAS Table parallel scoring modes; partial results are displayed immediately
- **Save batch results as scenarios** — select rows from parallel scoring results and save them as SAS Decision test scenarios (score definitions)
  - Checkbox column with select-all and shift+click range selection
  - Shared folder, description, and CAS output library across all scenarios
  - Sequential naming (`{baseName}_1`, `{baseName}_2`, …) with progress bar
- **Standalone UI Apps mode** — run a UI app without the sidebar, header, or navigation chrome via a `?standalone=true` query parameter
  - "Standalone" button in the UI App runner header to enter standalone mode
  - "Exit Standalone" bar to return to the full application
  - "Copy Standalone Link" button in the UI Builder toolbar to copy a shareable direct link
- **Clear cached results** when switching between Single Execution, Parallel (CSV), and Parallel (CAS Table) modes
- **Replace Module** in the UI Apps builder — swap the underlying module of an existing UI app with a two-step dialog
  - Browse and search modules with Model/Decision type indicator and type filter
  - Parameter mapping screen with auto-match by name, data types displayed for orientation, and per-field dropdown to remap or remove fields
- **User Guide** — added `USER-GUIDE.md` covering all application features, from getting connected through scoring, UI Apps, View Flows, and Test Coverage Analysis

### Fixed

- **UI Apps Delete and Export buttons** now work inside sandboxed iframes (SAS Visual Analytics Job Definition mode) — replaced `window.confirm()` with an inline confirmation banner and added clipboard fallback for export when programmatic downloads are blocked

## [2.0.0] - 2026-04-13

### Added

- **View Flows** page — new primary navigation entry for exploring SAS Intelligent Decisioning decision flows as interactive diagrams
  - Paginated, searchable decision list with sortable Name column, client-side case-insensitive filtering on name and description, and full API pagination to fetch all decisions
  - Interactive flow diagram (React Flow + Dagre auto-layout) with all node types: sub-decisions, rule sets, models, code files, conditions, assignments, A/B tests, parallel processes, record contacts, treatment groups, and segmentation trees
  - Sub-decision recursive expansion up to depth 3 with color-coded group boxes
  - Node inspection side panel with rich API-fetched metadata for rule sets (rules, conditions, actions), models (algorithm, variables, properties), code files (inline preview, syntax-highlighted viewer via Prism.js), treatment groups (member definitions, attributes, eligibility), segmentation trees (split conditions, outcomes, decision tree), and variable assignments/mappings
  - Markdown + Mermaid diagram export with enriched node details
  - Deep links to SAS Intelligent Decisioning for all asset types
  - Clickable API links in side panel with deep links to SAS Intelligent Decisioning / SAS Model Manager where applicable
  - Workflow status display in flow header showing current state, last modified by/date, or "No Workflow" when unassigned
  - Workflow history popup with timeline view of all state transitions (from/to, who, when, comments)
  - Workflow information included in Markdown export (state, history table)
  - Code viewer popup with Prism.js syntax highlighting for Python, DS2, SQL, and Query code files (ESC to dismiss)
  - Legend, minimap, and zoom controls on the flow diagram
- **View Flow** button on Module Details page for Decision-type modules — navigates directly to the flow diagram
- **Flow diagram icon** on Test Coverage page for decision items — links to the in-app flow viewer
- **Test Coverage Analysis** page — new primary navigation entry that collects all Decisions, Business Rules, Code Files, Treatment Definitions, and Segmentation Trees from SAS Viya, links them to Score Definition test scenarios, and visualises coverage
  - Real-time progress indicator showing collection status across all 5 asset types + score definitions
  - Summary dashboard with circular coverage gauge, stat cards (total/covered/uncovered), and horizontal bar charts per asset type color-coded by coverage level
  - Filterable, sortable detail table of all assets with search, type filter, and coverage filter
  - Deep links to SAS Intelligent Decisioning for each asset type (Decisions, Business Rules, Code Files, Treatment Definitions, Segmentation Trees)
  - Export to Markdown report and CSV
- **Load Scenario** for Decision modules in single scoring mode — loads saved test scenarios from Score Definitions back into the input form, with reverse variable name mapping (decision names → MAS parameter names) and automatic value unwrapping for dates, datetimes, and datagrid types

### Changed

-   Improved the setup instructions in the main README.md

## [1.3.0] - 2026-03-20

### Added

- "Created By" column in the module list table
- Type filter dropdown (All / Model / Decision) in the module list toolbar with server-aware filtering across all pages
- "Filtered to X / Y modules" counter in the page header when search or type filter is active
- Version display in Module Information for Decision modules (fetched from decision flow revision as majorRevision.minorRevision)
- Version display in Module Information for Model modules (fetched from `/modelPublish/models` as modelVersionId)
- Decision description field in Module Information with text wrapping and ellipsis
- Source Link and Version columns in batch scoring CSV uploaded to CAS
- Model Manager deeplinks now include the model version path (`/versions/{modelVersionId}`)
- "Save as Scenario" button for Decision modules after a successful single score — saves input values and expected outputs as a score definition back to SAS Viya, with SAS Content folder browser, CAS output library selection, and automatic MAS-to-decision variable name mapping (fetches decision flow signature for case-correct names, strips trailing `_` suffix)

### Changed

- Removed Scope and Revision columns from the module list table
- Removed Revision field from Module Information for Decision and Model type modules (replaced by Version)

### Fixed

- Increased scoring request timeout from 30s to 120s to prevent 499 (client closed) errors when decisions take longer to execute
- Switching between Single Execution and Parallel (CSV Upload) modes now clears previous results

## [1.2.0] - 2026-03-19

### Added

- Markdown text blocks in UI Builder with inline image support (`![alt](url)`)
- Move fields between sections via "Placement > Section" dropdown
- Hidden inputs with default values sent silently on every execution
- Output formatting: configurable decimal places for rounding numeric outputs
- Output value mappings: translate raw values to display labels (e.g. 1 → Yes)
- Gauge customization: configurable range (min/max) and color stop thresholds
- Slider step size configuration
- Dropdown widget support for numeric input parameters
- SAS code example in View API Call (single row scoring using `proc json`, `proc http` with `oauth_bearer=sas_services`)
- Parallel scoring code examples in View API Call for Python (ThreadPoolExecutor), JavaScript (worker pool), and SAS (`proc ds2` with threaded HTTP)
- Single Row / Parallel toggle in View API Call to switch between code example modes

### Changed

- "Batch (CSV Upload)" execution mode renamed to "Parallel (CSV Upload)"
- Section titles in the builder are now visually editable (hover/focus indicators)
- Side-by-side layout no longer shows redundant "Input"/"Results" headings

### Fixed

- Text blocks not rendering in side-by-side layout mode
- Reset clearing hidden input defaults
- package-lock.json out of sync with package.json (caused CI build failures)

## [1.1.0] - 2026-03-10

### Added

- Ability to create small UIs on top of models with a score step and decisions with an execute step

## [1.0.3] - 2026-03-02

### Fixed

- Fixed infinite request loop when loading modules with spaces or special characters in their names (e.g., "Credit Card Fraud Agent2_1"). The app would repeatedly fetch the same module hundreds of times without displaying results due to a URL encoding mismatch between the router and the API response.
- Fixed search filter breaking when module names contain single quotes. Quotes are now properly escaped using SAS filter syntax (`''`).
- Fixed deeplinks to SAS Intelligent Decisioning and SAS Model Manager pointing to `localhost` instead of the actual SAS Viya server URL when running in the Electron app.

### Changed

- External links (API documentation, SAS Intelligent Decisioning deeplinks, SAS Model Manager deeplinks) now open in the user's default web browser instead of a new Electron window.
- Large datagrid outputs in scoring results are now contained within a scrollable area (max-height 400px) with sticky column headers, preventing wide or tall datagrids from overflowing the page layout.

## [1.0.2] - 2026-02-28

### Fixed

- Fixed path error in Electron build configuration.

## [1.0.1] - 2026-02-28

### Changed

- Updated package.json configuration.

## [1.0.0] - 2026-02-28

### Added

- Initial release of SAS MAS Scorer.
- Module list with search, sort, and pagination.
- Module detail view with steps, submodules, and source code display.
- Interactive scoring panel for executing module steps with input parameters.
- Batch scoring via CSV upload.
- Support for datagrid output rendering.
- SAS Viya authentication (browser cookie-based and Electron OAuth/PKCE).
- Electron desktop app with connection management and multi-server support.
- Deeplinks to SAS Intelligent Decisioning and SAS Model Manager for published modules.
- Job Definition build mode for embedding in SAS Visual Analytics.
