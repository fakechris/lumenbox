<!-- doc: health
     title: Health
     family: manual
     status: current
     covers: health
     audience: user
     updated: 2026-12-25
-->
# Health

How the work has been going: what finished, what failed and why, how long things took, and how long people were waited for.

## What it is

The health page adds up what every turn, model call, tool, approval and routine run recorded about itself. A *turn* is one stretch of
an agent's work, from what set it off to its end. You need to be an Admin to open the page.

## How to do it

### In the app

- **Open it:** *Settings* → *System* → *Open the health page*.
- **Choose a time:** today, 7 days, 30 days or 90 days. The days are those of your own time zone.
- **Look at one agent:** pick it under *Agent*. Every figure follows.
- **See why turns did not finish:** the reasons are listed under the charts, the most common first.
- **Compare models, tools and routines:** each has a table with its failures and times.
- **Read the chart as numbers:** *As a table*.

### In a chat

There is no command for it in a chat.

### From the command line

There is no command for it.

## Where to see the result

- **Typical** is the middle one: half took less, half took more.
- **Slowest 10%** is the time that one in ten took or passed. It needs at least 10 timings.
- **Stopped** is not failed: a person pressed stop, something more urgent came, or a budget ran out.
- **Unknown** has no recorded end. It is never counted as finished or as failed.
- *What these figures cover*, under the totals, says how much is unknown and where the record starts.

## Limits

- Model and tool calls that were removed before this version cannot be brought back.
- Times are within 5%.
- Each try of a routine counts as a run.
- Agents you may not read are in the totals without their names.
- The page shows what happened. It sends no warnings.

## Next

- [Usage](usage.md): what the work used.
- [Automations](automations.md): change or pause a routine that keeps failing.
