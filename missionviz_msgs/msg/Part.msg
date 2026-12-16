# One vehicle / object in the recording. Parts form a tree via `parent`
# (the same edges the TF frame tree uses, e.g. "body:booster->vehicle").
string id              # unique, used in topic paths: /mviz/<id>/...
string label
string parent          # empty string = root of the tree
float64 born           # s since recording epoch
float64 died           # s since epoch, -1 = still alive at the end
missionviz_msgs/Model model
