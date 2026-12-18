# Remote watch: CPU, memory pressure and disk latency of another machine

## Why

When the work runs on a machine elsewhere (a cloud VM), nothing on this Mac
shows when that machine struggles. A chip in the sidebar's footer gives the
glance Activity Monitor's dock icon gave: a half-hour sparkline per metric,
green, amber or red by how bad it was, and the latest value. Clicking it opens
the new-session form with a prompt to look into it, naming the worst metric and
the readings.

## The line format

Each `cpuWatch.remotes` entry is a `name` and a `command`, from config only.
helm runs the command with `/bin/sh -c`, keeps it running (restarting it with a
backoff when it exits or goes quiet for two minutes), and reads its stdout a
line at a time. A line is named values, in any order:

```
cpu=34 mem=1.2 io=8.5
```

| name  | what                                                                              | amber | red    |
| ----- | --------------------------------------------------------------------------------- | ----- | ------ |
| `cpu` | CPU busy, percent of the whole machine                                            | 60%   | 80%    |
| `mem` | memory pressure: percent of time tasks stalled on memory (Linux PSI `some avg10`) | 5%    | 20%    |
| `io`  | disk latency: ms a disk request took, on average                                  | 20 ms | 100 ms |

A bare number is CPU, so a command that prints only that keeps working. Any
metric may be left out; names helm does not know are skipped. CPU's red is
`cpuWatch.hotPercent` (80) and its amber three quarters of that. Any metric red
for `cpuWatch.hotMinutes` (5) tints the chip's name.

## When there is no data

helm reads the command's stderr for one thing: to say why a run ended with no
data. It keeps the last few lines and the exit status, and the chip reads:

- **needs sign-in** (amber), when stderr matches a known lapsed-login message:
  gcloud's "You do not currently have an active account" or "Reauthentication
  failed", aws's `aws sso login`, az's `az login`, ssh's
  `Permission denied (publickey)`. The hover names the command to run
  (`gcloud auth login`); once the login is back, the next retry brings the data
  back by itself.
- **error**, when it exited for another reason. The hover gives the exit status
  and the stderr line that reads most like the error.
- **no data**, before the first sample, with the reason ("silent for 2 min") in
  the hover.

So **do not send the command's stderr to `/dev/null`**. Without it helm has only
the exit status, and the hover says that stderr was thrown away. stderr is never
read for samples, so noise there (gcloud's "External IP address was not found"
and the like) does no harm.

## A reader for Linux

This prints one line every five seconds from `/proc` alone (no `sysstat`): CPU
from `/proc/stat`, memory pressure from `/proc/pressure/memory`, and disk
latency as the change in milliseconds spent on reads and writes over the change
in requests completed, for whole disks in `/proc/diskstats`.

```sh
exec awk 'BEGIN {
  while (1) {
    while ((getline l < "/proc/stat") > 0) { split(l, f, " "); if (f[1] == "cpu") { t = 0; for (i = 2; i in f; i++) t += f[i]; id = f[5] + f[6] } }
    close("/proc/stat")
    n = 0; ms = 0
    while ((getline l < "/proc/diskstats") > 0) { split(l, f, " "); if (f[3] ~ /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+)$/) { n += f[4] + f[8]; ms += f[7] + f[11] } }
    close("/proc/diskstats")
    m = ""
    while ((getline l < "/proc/pressure/memory") > 0) if (l ~ /^some/ && match(l, /avg10=[0-9.]+/)) m = substr(l, RSTART + 6, RLENGTH - 6)
    close("/proc/pressure/memory")
    if (pt) {
      dt = t - pt; dn = n - pn
      printf "cpu=%.0f", (dt > 0 ? 100 * (dt - (id - pid)) / dt : 0)
      if (m != "") printf " mem=%s", m
      printf " io=%.1f\n", (dn > 0 ? (ms - pms) / dn : 0)
      fflush()
    }
    pt = t; pid = id; pn = n; pms = ms
    system("sleep 5")
  }
}'
```

To send it over ssh without a quoting puzzle, base64 it and decode it there:

```sh
B64=$(base64 < reader.sh | tr -d '\n')
# the command for config:
ssh -o BatchMode=yes -o ServerAliveInterval=30 host.example "echo $B64 | base64 -d | sh"
# no 2>/dev/null: helm shows stderr when the command fails
```

The same works through
`gcloud compute ssh ... --command="echo $B64 | base64 -d | sh"`.
