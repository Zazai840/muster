# Code

Pattern: list on the left, full item on the right, as the Inbox [A8, A182]. Differs: the list is the result's changed files, not results
Goal and main action: read an agent's code and leave notes; Send notes back [A131]
Interaction: read and annotate only; agents make every change; there is no way to edit a line [A29]
Reached from a result's Open in Code link [A126]; Code in the sidebar returns to the last result opened
Layout: files left, one row per changed file with +added and −removed counts; the diff of the picked file on the right, a few lines of context around each change [A182]
Type: the body font at 13 px; added and removed lines carry a + or − sign in success or danger, never a fill [A183]
Notes: click a line, or Enter on it, to open a note beside it; Add note keeps it, Escape or Cancel closes it; a line with a note has a warning edge; Remove deletes it
Actions: Send notes back, the one main button; it goes through Send back, so the result leaves the Inbox and the agent redoes it with the notes, each naming its file and line [A131, A167]. Disabled until there is a note
Sizes: as the Inbox: under 900 px the sidebar is icons; files and diff stay side by side [A118]
Interaction keys: tab order sidebar, files, diff lines, Send notes back; up and down move between files
Not a pull request page: Code looks like Muster's other screens, with no tabs, tree, gutter or minimap [A148]

| State | Answer |
| --- | --- |
| ideal | A131, A182 |
| no results | A184 |
| first use | A184 |
| loading | loading via the Inbox's handling [A138] |
| partial | A184 |
| error | error via the Inbox's handling [A138]; a result that left the Inbox says so [A184] |
| offline | offline via the Inbox's handling [A138]; Send notes back is disabled |
| done | A184 |
| no access | no access via the Inbox's handling [A138] |
