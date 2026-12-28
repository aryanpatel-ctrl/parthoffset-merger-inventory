# Where the platform runs (no secrets here). Every script of the pipeline reads this file, on GitHub, on a computer and
# on the server.
NAME=newerp-uat                                  # service, database container and nginx site carry this name
HOST=newerp-uat.parthoffset.com         # the one web address: screens and API
SERVER_IP=187.53.132.194
RUN_USER=newerpuat                               # the app's own user on the server: not root, no other app's files
APP=/srv/newerp-uat                              # releases/<version>, current -> the live one, shared/, backups/
API_PORT=4140
DB_PORT=5441
