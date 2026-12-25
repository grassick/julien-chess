"""Trains the neural network that scores positions, and writes network.js.

  python tools/train.py <data from label.js> <output network.js> [middle layer size] [passes] [threads]

Needs PyTorch and NumPy. The whole recipe:

  node tools/selfplay.js games.txt 5 12 900
  node tools/label.js games.txt data.bin <stockfish.js> 14
  python tools/train.py data.bin network.js

engine.js explains how the network works. Always play the result against the old
engine with tools/match.js: better predictions do not always mean better play.
"""
import base64, json, sys, time
import numpy as np, torch

if len(sys.argv) < 3: sys.exit(__doc__)
data_file, output = sys.argv[1:3]
SIZE, PASSES, THREADS = (int(a) for a in (sys.argv[3:] + ["32", "36", "8"][len(sys.argv) - 3:]))
BATCH, EMPTY = 4096, 768
torch.set_num_threads(THREADS)
torch.manual_seed(1)

def prepare(rows):
    white = rows[:, :32].astype(np.int64)
    none = white == EMPTY
    black = np.where(white < 384, white + 384, white - 384) ^ 56   # the same board, seen from the other side
    black[none] = EMPTY
    turn = torch.from_numpy(rows[:, 32].astype(np.int64))
    white, black = torch.from_numpy(white), torch.from_numpy(black)
    ours = torch.where(turn[:, None] == 0, white, black)
    theirs = torch.where(turn[:, None] == 0, black, white)
    score = torch.from_numpy(rows[:, 33].astype(np.float32)) * (1 - 2 * turn)
    result = torch.from_numpy(rows[:, 34].astype(np.float32) / 2)
    result = torch.where(turn == 0, result, 1 - result)
    # What to predict: the winning chances, mostly from Stockfish and a little from who really won.
    chance = torch.sigmoid(score * 0.00368)
    target = torch.where(torch.from_numpy(rows[:, 34] >= 0), 0.9 * chance + 0.1 * result, chance)
    group = ((torch.from_numpy((~none).sum(1)) - 1) // 4).clamp(0, 7)   # by how many pieces are left
    # Without a king at home nobody can castle, so the mirror image is worth the same.
    mirrors = ~((white == 324) | (white == 764)).any(1)
    return ours, theirs, group, target, mirrors

class Network(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.inputs = torch.nn.EmbeddingBag(769, SIZE, mode="sum", padding_idx=EMPTY)
        torch.nn.init.uniform_(self.inputs.weight, -0.08, 0.08)
        self.inputs.weight.data[EMPTY] = 0
        self.bias = torch.nn.Parameter(torch.full((SIZE,), 0.1))
        self.output = torch.nn.Linear(2 * SIZE, 8)
        torch.nn.init.uniform_(self.output.weight, -0.1, 0.1)
    def forward(self, ours, theirs, group):
        middle = torch.cat([self.inputs(ours) + self.bias, self.inputs(theirs) + self.bias], 1).clamp(0, 1) ** 2
        return torch.sigmoid(self.output(middle).gather(1, group[:, None])[:, 0])

rows = np.fromfile(data_file, dtype=np.int16).reshape(-1, 35)
# Keep whole blocks aside for checking, because neighbors come from the same game.
aside = np.arange(len(rows)) // min(4000, max(1, len(rows) // 40)) % 20 == 7
train, check = prepare(rows[~aside]), prepare(rows[aside])
n = len(train[3])
print(f"{n} positions to learn from, {len(check[3])} kept aside", flush=True)

def error(d):
    with torch.no_grad():
        guess = torch.cat([net(*(x[i:i + 65536] for x in d[:3])) for i in range(0, len(d[3]), 65536)])
    return 100 * ((guess - d[3]) ** 2).mean().sqrt().item()

net, started = Network(), time.time()
optimizer = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=0)
schedule = torch.optim.lr_scheduler.OneCycleLR(optimizer, 8e-3, total_steps=PASSES * (n // BATCH) + 1, pct_start=0.1)
for p in range(1, PASSES + 1):
    order = torch.randperm(n)
    for k in range(n // BATCH):
        i = order[k * BATCH:(k + 1) * BATCH]
        flip = ((torch.rand(BATCH) < 0.5) & train[4][i])[:, None]
        ours, theirs = (torch.where(flip & (x[i] < EMPTY), x[i] ^ 7, x[i]) for x in train[:2])
        loss = ((net(ours, theirs, train[2][i]) - train[3][i]) ** 2).mean()
        optimizer.zero_grad(); loss.backward(); optimizer.step(); schedule.step()
        with torch.no_grad():   # so that the whole numbers below stay small enough
            net.inputs.weight.clamp_(-1.98, 1.98); net.output.weight.clamp_(-1.98, 1.98)
    if p % 6 == 0 or p == PASSES:
        print(f"pass {p}: off by {error(check):.2f}% on positions it never saw ({time.time() - started:.0f} s)", flush=True)

# Whole numbers are faster: the middle layer times 255, the output times 64.
weights = [net.inputs.weight[:EMPTY] * 255, net.bias * 255, net.output.weight * 64]
weights = np.concatenate([w.detach().round().short().numpy().ravel() for w in weights]).astype("<i2")
bias = (net.output.bias.detach() * 64 * 255).round().int().tolist()
with open(output, "w") as f:
    f.write(f"""/*
 * The numbers of the neural network that scores positions (see EVALUATION in engine.js).
 * Made by tools/train.py: do not change them by hand.
 */
const NETWORK = {{
  hidden: {SIZE},
  weights: '{base64.b64encode(weights.tobytes()).decode()}',
  bias: {json.dumps(bias)},
}};

if (typeof module !== 'undefined') module.exports = NETWORK;
""")
print(f"{output} written")
