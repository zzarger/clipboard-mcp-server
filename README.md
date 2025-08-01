# Clipboard MCP Server

An MCP (Model Context Protocol) server that provides clipboard access tools for Windows.

## Features

- **read_clipboard**: Read current clipboard contents
- **write_clipboard**: Write text to clipboard

## Installation

1. Install dependencies:
```bash
npm install
```

2. Build the project:
```bash
npm run build
```

## Configuration for Claude Code

Add this to your Claude Code MCP configuration:

```json
{
  "mcpServers": {
    "clipboard": {
      "command": "node",
      "args": ["C:\\Users\\zainz\\coding\\clipboard-mcp-server\\dist\\index.js"],
      "env": {}
    }
  }
}
```

## Usage

Once configured, you can use these tools in Claude Code:

- `read_clipboard`: Returns the current clipboard contents
- `write_clipboard`: Writes text to the clipboard

## Running Standalone

For testing purposes, you can run the server directly:

```bash
npm start
```