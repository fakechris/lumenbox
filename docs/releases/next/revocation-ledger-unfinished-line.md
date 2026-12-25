section: Fixed
inv: INV-3506

LumenBox now starts after being stopped in the middle of recording a stop or a revocation. Before, the half-written last line of that record kept it from starting at all, with an error that said nothing a person could act on. Every completed record is kept; a record that is damaged anywhere else still stops the start and says to restore it.
