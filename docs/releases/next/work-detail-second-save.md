section: Fixed
inv: INV-3883
The work panel: saving a work's level or prerequisites twice in a row keeps everything the second save changed. Before, the second save was compared with the work as the panel was first drawn and could leave a field out or send nothing; and a refused save could end on "Saved" from the one before it.
