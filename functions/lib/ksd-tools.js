// The KS_D tool list as the KANASAKA MCP endpoint offers it, and the least tier of grant each tool needs. Generated from KS_D's own list
// (`KSD_TOOLS_OUT=file cargo test --lib dump_tool_list -- --ignored`, in KS_D/src-tauri) and trimmed: what only makes sense on the person's own machine
// (mount, export) and what creates or deletes a whole database is not offered to an agent reaching in through an account.
// tests/ksd-mcp.test.mjs checks every tool here has a tier and that nothing is offered that is not in this list.

export const KSD_TOOLS = [
  {
    "description": "List the databases this token may use.",
    "inputSchema": {
      "properties": {},
      "required": [],
      "type": "object"
    },
    "name": "list_databases"
  },
  {
    "description": "Open a database so its files can be used. Only works if the person allowed agents to unlock it.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "unlock_database"
  },
  {
    "description": "Lock a database.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "lock_database"
  },
  {
    "description": "List the segments (top-level areas) of a database.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "list_segments"
  },
  {
    "description": "Add a segment to a database.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "A name for it.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "name"
      ],
      "type": "object"
    },
    "name": "create_segment"
  },
  {
    "description": "Rename a segment.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "The new name.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment",
        "name"
      ],
      "type": "object"
    },
    "name": "rename_segment"
  },
  {
    "description": "List the files and folders in a folder.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment"
      ],
      "type": "object"
    },
    "name": "list_dir"
  },
  {
    "description": "Details of one file or folder.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "stat"
  },
  {
    "description": "Read a file's content, up to 8 MiB at a time. Text comes back as text; a picture (png, jpg, gif, webp) that fits comes back as an image you can look at; anything else as base64. Use offset and length to read the rest.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "length": {
          "type": "integer"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        },
        "offset": {
          "type": "integer"
        },
        "version": {
          "type": "integer"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "read_file"
  },
  {
    "description": "Create a file, or write a new version of an existing one (the old content is kept). Give text or base64. For files over about 150 KB use the upload endpoint described in the server's instructions.",
    "inputSchema": {
      "properties": {
        "base64": {
          "description": "The content as base64.",
          "type": "string"
        },
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "The file's name.",
          "type": "string"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        },
        "text": {
          "description": "The content as text.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment",
        "name"
      ],
      "type": "object"
    },
    "name": "write_file"
  },
  {
    "description": "Make a folder.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "The folder's name.",
          "type": "string"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment",
        "name"
      ],
      "type": "object"
    },
    "name": "make_dir"
  },
  {
    "description": "Move a file or folder to another folder in the same segment, optionally renaming it.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "A new name, if wanted.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "move"
  },
  {
    "description": "Copy a file or folder into a folder.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "copy"
  },
  {
    "description": "Rename a file or folder.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "name": {
          "description": "The new name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node",
        "name"
      ],
      "type": "object"
    },
    "name": "rename"
  },
  {
    "description": "Move a file or folder to the trash. It can be restored; only the person can empty the trash.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "trash"
  },
  {
    "description": "Put something back from the trash.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "restore"
  },
  {
    "description": "List what is in a segment's trash.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment"
      ],
      "type": "object"
    },
    "name": "list_trash"
  },
  {
    "description": "List the saved versions of a file, newest first.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        }
      },
      "required": [
        "db",
        "node"
      ],
      "type": "object"
    },
    "name": "list_versions"
  },
  {
    "description": "Make an older version of a file the current one (as a new version).",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        },
        "version": {
          "type": "integer"
        }
      },
      "required": [
        "db",
        "node",
        "version"
      ],
      "type": "object"
    },
    "name": "restore_version"
  },
  {
    "description": "Find files and folders in a segment whose name contains some text. Private segments are never searched.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "query": {
          "description": "Text to look for.",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment",
        "query"
      ],
      "type": "object"
    },
    "name": "search_names"
  },
  {
    "description": "Run a command inside a database, as files, to build, test or run what is stored there. The command runs in a sandbox with NO network, a private /tmp and an empty home; it can read the system and the usual toolchains (cargo, node, python) and can write only inside the database. Give the program and its arguments as a list. `dir` is the folder to run in, starting at a segment (for example Documents/myapp). Folders such as node_modules, target and dist are kept in memory and are not stored. Needs Terminal access to be on in KS_D, and an Admin grant on the whole database. Output is the end of stdout and stderr. For a server or a long build set background and ask exec_status.",
    "inputSchema": {
      "properties": {
        "background": {
          "description": "Return at once with a job to ask about.",
          "type": "boolean"
        },
        "command": {
          "description": "The program and its arguments, for example [\"npm\", \"test\"]. For a shell line use [\"sh\", \"-c\", \"cargo build && cargo test\"].",
          "items": {
            "type": "string"
          },
          "type": "array"
        },
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "dir": {
          "description": "The folder to run in, from a segment: Documents/myapp.",
          "type": "string"
        },
        "timeout_seconds": {
          "description": "How long it may run: 120 unless asked, 1800 at most.",
          "type": "integer"
        }
      },
      "required": [
        "db",
        "dir",
        "command"
      ],
      "type": "object"
    },
    "name": "exec"
  },
  {
    "description": "How a background command is going and what it has printed so far.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "job": {
          "type": "integer"
        }
      },
      "required": [
        "db",
        "job"
      ],
      "type": "object"
    },
    "name": "exec_status"
  },
  {
    "description": "End a background command and everything it started.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "job": {
          "type": "integer"
        }
      },
      "required": [
        "db",
        "job"
      ],
      "type": "object"
    },
    "name": "exec_kill"
  },
  {
    "description": "Where a database stands against its copy in KS_D cloud: its cloud mode (on, live or paused), whether it is in sync, ahead (changed here, not pushed), behind (changed in the cloud, not pulled) or diverged (both).",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "cloud_status"
  },
  {
    "description": "The commit history of a database in KS_D cloud, newest first: id, when, which device, message, size.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "limit": {
          "description": "How many commits (default 20).",
          "type": "integer"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "cloud_log"
  },
  {
    "description": "Commit the database as it is now and push it to KS_D cloud. Refused when the cloud has newer changes (pull first) or when the database is cloud-only. Only Live and Paused databases can be pushed.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "message": {
          "description": "What changed, in a few words.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "cloud_push"
  },
  {
    "description": "Bring the latest commit from KS_D cloud into the database here, replacing the local copy. Refused when the database has local changes that were not pushed, when it is open, or when it is cloud-only.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "cloud_pull"
  },
  {
    "description": "Change a text file by replacing exact text in it, as a new version (the old one is kept). `old` must occur once, unless replace_all is set. Reads and writes the whole file, so it is for files up to a few MiB.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "new": {
          "description": "What to put in its place (may be empty).",
          "type": "string"
        },
        "node": {
          "description": "The id of a file or folder, as listed.",
          "type": "string"
        },
        "old": {
          "description": "The exact text to replace.",
          "type": "string"
        },
        "replace_all": {
          "type": "boolean"
        }
      },
      "required": [
        "db",
        "node",
        "old",
        "new"
      ],
      "type": "object"
    },
    "name": "edit_file"
  },
  {
    "description": "Find the text files in a segment (all of it, or one folder and what is below) that contain some text, with the line numbers and lines. Up to 50 matches, files up to 1 MiB. Private segments are never searched.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        },
        "max": {
          "type": "integer"
        },
        "parent": {
          "description": "The id of the folder to work in; leave out for the top of the segment.",
          "type": "string"
        },
        "query": {
          "description": "Text to look for (not case sensitive).",
          "type": "string"
        },
        "segment": {
          "description": "The segment: its id or its name (for example Documents).",
          "type": "string"
        }
      },
      "required": [
        "db",
        "segment",
        "query"
      ],
      "type": "object"
    },
    "name": "search_text"
  },
  {
    "description": "The commands of this database that are running or were run lately, with how each is going. Use exec_status for one's output.",
    "inputSchema": {
      "properties": {
        "db": {
          "description": "The database: its id or its name.",
          "type": "string"
        }
      },
      "required": [
        "db"
      ],
      "type": "object"
    },
    "name": "exec_list"
  }
];

export const KSD_TIERS = {
  "list_databases": "read",
  "unlock_database": "read",
  "lock_database": "read",
  "list_segments": "read",
  "create_segment": "write",
  "rename_segment": "write",
  "list_dir": "read",
  "stat": "read",
  "read_file": "read",
  "write_file": "write",
  "make_dir": "write",
  "move": "write",
  "copy": "write",
  "rename": "write",
  "trash": "write",
  "restore": "write",
  "list_trash": "read",
  "list_versions": "read",
  "restore_version": "write",
  "search_names": "read",
  "exec": "admin",
  "exec_status": "read",
  "exec_kill": "admin",
  "exec_list": "read",
  "edit_file": "write",
  "search_text": "read",
  "cloud_status": "read",
  "cloud_log": "read",
  "cloud_push": "write",
  "cloud_pull": "admin"
};

export const TIER_RANK = { read: 1, write: 2, admin: 3 };
