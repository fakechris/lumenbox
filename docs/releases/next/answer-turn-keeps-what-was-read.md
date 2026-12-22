section: Security
inv: INV-3435

After an agent used a secret, a call that leaves the box is put to a person first. Answering that request used to start the agent's next turn clean: the same call, sent again, ran without asking, even when the answer had been a refusal. The turn your answer opens now counts as one that read the secret, so a refused call is asked again instead of run, and anything else it sends out is asked for as before.
