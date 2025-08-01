# Clipboard MCP Server

A secure MCP (Model Context Protocol) server that provides comprehensive clipboard access tools for Windows with enterprise-grade security features.

## 🚀 Features

### Core Clipboard Operations
- **read_clipboard**: Read current clipboard contents (text and images)
- **write_clipboard**: Write text to clipboard with size validation
- **get_clipboard_history**: Retrieve encrypted clipboard history with filtering
- **get_clipboard_entry**: Get specific clipboard entry by ID
- **clear_clipboard_history**: Securely clear all clipboard history

### Monitoring & Automation
- **start_clipboard_monitoring**: Begin automatic clipboard change detection
- **stop_clipboard_monitoring**: Stop clipboard monitoring

### 🔒 Security Features
- **AES-256-GCM Encryption**: All clipboard history encrypted with authenticated encryption
- **PBKDF2 Key Derivation**: 100,000 iterations with salt for key security
- **Rate Limiting**: 10 operations per second to prevent abuse
- **Input Validation**: Comprehensive validation using Zod schemas
- **Path Traversal Protection**: Secure file handling with path validation
- **PowerShell Injection Prevention**: Encoded command execution
- **Resource Limits**: Configurable size limits (1MB per entry, 10MB total)

## 📦 Installation

1. **Clone and install dependencies:**
```bash
git clone https://github.com/zzarger/clipboard-mcp-server.git
cd clipboard-mcp-server
npm install
```

2. **Set up encryption key (REQUIRED for security):**
```bash
# Generate a strong key
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Set as environment variable (Windows)
setx CLIPBOARD_ENCRYPTION_KEY "your-generated-key-here"

# Or create .env file
echo CLIPBOARD_ENCRYPTION_KEY=your-generated-key-here > .env
```

3. **Build the project:**
```bash
npm run build
```

## ⚙️ Configuration for Claude Code

Add this to your Claude Code MCP configuration:

```json
{
  "mcpServers": {
    "clipboard": {
      "command": "node",
      "args": ["C:\\path\\to\\clipboard-mcp-server\\dist\\index.js"],
      "env": {
        "CLIPBOARD_ENCRYPTION_KEY": "your-strong-encryption-key-here"
      }
    }
  }
}
```

## 🔧 Environment Variables

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `CLIPBOARD_ENCRYPTION_KEY` | 256-bit encryption key (hex) | `default-key-change-me` | **Yes (Production)** |
| `MAX_OPERATIONS_PER_WINDOW` | Rate limit operations | `10` | No |
| `RATE_LIMIT_WINDOW` | Rate limit window (ms) | `1000` | No |
| `MAX_ENTRY_SIZE` | Max clipboard entry size | `1048576` (1MB) | No |
| `MAX_CONTENT_SIZE` | Max total history size | `10485760` (10MB) | No |

## 📋 Usage Examples

### Basic Operations
```typescript
// Read current clipboard
await readClipboard()

// Write text to clipboard
await writeClipboard("Hello, World!")

// Get clipboard history (last 10 entries)
await getClipboardHistory({ limit: 10, type: 'text' })
```

### Monitoring
```typescript
// Start monitoring clipboard changes
await startClipboardMonitoring()

// Stop monitoring
await stopClipboardMonitoring()
```

### History Management
```typescript
// Get specific entry
await getClipboardEntry("entry-id-here")

// Clear all history
await clearClipboardHistory()
```

## 🛡️ Security Best Practices

1. **Always set a strong encryption key** - Never use the default key in production
2. **Monitor rate limiting** - Check logs for potential abuse attempts
3. **Regular key rotation** - Rotate encryption keys periodically
4. **Audit clipboard history** - Regularly review stored data for sensitive information
5. **Minimal privileges** - Run with least required permissions
6. **Keep dependencies updated** - Regular security updates

## 🔍 Monitoring & Debugging

### Running Standalone
```bash
# Development mode
npm run dev

# Production mode
npm start

# With debug logging
DEBUG=clipboard-mcp npm start
```

### Health Checks
The server logs security warnings and operational status to stderr.

## 📁 File Structure

```
clipboard-mcp-server/
├── src/
│   └── index.ts          # Main server implementation
├── docs/
│   └── CLAUDE.md         # Development notes (gitignored)
├── dist/                 # Compiled JavaScript
├── .env                  # Environment variables
├── .gitignore           # Git ignore rules
├── package.json         # Dependencies and scripts
└── README.md           # This file
```

## 🚨 Security Warnings

- **Default Key Warning**: Server warns if using default encryption key
- **Rate Limiting**: Operations are rate-limited to prevent abuse
- **Size Limits**: Large clipboard entries are rejected
- **Path Validation**: All file operations are path-validated

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Implement security-first changes
4. Add comprehensive tests
5. Submit a pull request

## 📄 License

MIT License - See LICENSE file for details

## 🆘 Support

- **Issues**: [GitHub Issues](https://github.com/zzarger/clipboard-mcp-server/issues)
- **Security**: Report security issues privately via email

---

**⚠️ Security Notice**: This server handles potentially sensitive clipboard data. Always use strong encryption keys and follow security best practices in production environments.