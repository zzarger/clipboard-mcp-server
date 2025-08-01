#!/usr/bin/env node

import 'dotenv/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { exec } from 'child_process';
import { promisify } from 'util';
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync, constants } from 'fs';
import { access } from 'fs/promises';
import { join, resolve, normalize } from 'path';
import { tmpdir, homedir } from 'os';
import { createHash, randomBytes, pbkdf2Sync, createCipherGCM, createDecipherGCM } from 'crypto';
import { z } from 'zod';

const execAsync = promisify(exec);

interface ClipboardHistoryEntry {
  id: string;
  timestamp: number;
  type: 'text' | 'image';
  content: string;
  preview: string;
  hash: string;
}

interface ClipboardHistory {
  entries: ClipboardHistoryEntry[];
  maxEntries: number;
}

const HISTORY_DIR = normalize(resolve(join(homedir(), 'AppData', 'Roaming', 'clipboard-mcp-server')));
const HISTORY_FILE = join(HISTORY_DIR, 'history.json');
const MAX_HISTORY_ENTRIES = 100;
const MONITOR_INTERVAL = 2000;
const MAX_CONTENT_SIZE = 10 * 1024 * 1024; // 10MB limit
const MAX_ENTRY_SIZE = 1024 * 1024; // 1MB per entry
const RATE_LIMIT_WINDOW = 1000; // 1 second
const MAX_OPERATIONS_PER_WINDOW = 10;
const ENCRYPTION_MASTER_KEY = process.env.CLIPBOARD_ENCRYPTION_KEY || 'default-key-change-me';
const SALT = 'clipboard-mcp-salt'; // In production, use a random salt per installation

let clipboardHistory: ClipboardHistory = { entries: [], maxEntries: MAX_HISTORY_ENTRIES };
let lastClipboardHash = '';
let monitoringActive = false;
let operationCounts: Map<number, number> = new Map();

// Input validation schemas
const ClipboardEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  type: z.enum(['text', 'image']),
  content: z.string(),
  preview: z.string(),
  hash: z.string()
});

const ClipboardHistorySchema = z.object({
  entries: z.array(ClipboardEntrySchema),
  maxEntries: z.number()
});

const server = new Server(
  {
    name: 'clipboard-mcp-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

function deriveKey(): Buffer {
  return pbkdf2Sync(ENCRYPTION_MASTER_KEY, SALT, 100000, 32, 'sha256');
}

function encryptData(data: string): string {
  const key = deriveKey();
  const iv = randomBytes(16);
  const cipher = createCipherGCM('aes-256-gcm', key, iv);
  
  let encrypted = cipher.update(data, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  
  const authTag = cipher.getAuthTag();
  
  // Return: iv + authTag + encrypted data (all hex)
  return iv.toString('hex') + authTag.toString('hex') + encrypted;
}

function decryptData(encryptedData: string): string {
  const key = deriveKey();
  
  // Extract IV (32 chars), auth tag (32 chars), and encrypted data
  const iv = Buffer.from(encryptedData.slice(0, 32), 'hex');
  const authTag = Buffer.from(encryptedData.slice(32, 64), 'hex');
  const encrypted = encryptedData.slice(64);
  
  const decipher = createDecipherGCM('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  
  return decrypted;
}

function isRateLimited(): boolean {
  const now = Math.floor(Date.now() / RATE_LIMIT_WINDOW);
  const currentCount = operationCounts.get(now) || 0;
  
  if (currentCount >= MAX_OPERATIONS_PER_WINDOW) {
    return true;
  }
  
  operationCounts.set(now, currentCount + 1);
  
  // Clean up old entries
  for (const [timestamp] of operationCounts) {
    if (timestamp < now - 5) {
      operationCounts.delete(timestamp);
    }
  }
  
  return false;
}

function validatePath(filePath: string): boolean {
  const normalizedPath = normalize(resolve(filePath));
  return normalizedPath.startsWith(HISTORY_DIR) || normalizedPath.startsWith(tmpdir());
}

function loadHistory(): void {
  try {
    if (!existsSync(HISTORY_DIR)) {
      mkdirSync(HISTORY_DIR, { recursive: true, mode: 0o700 });
    }
    
    if (existsSync(HISTORY_FILE)) {
      const encryptedData = readFileSync(HISTORY_FILE, 'utf8');
      const decryptedData = decryptData(encryptedData);
      const parsedData = JSON.parse(decryptedData);
      
      // Validate the loaded data
      const validatedData = ClipboardHistorySchema.parse(parsedData);
      clipboardHistory = validatedData;
    }
  } catch (error) {
    console.error('Failed to load clipboard history:', error);
    clipboardHistory = { entries: [], maxEntries: MAX_HISTORY_ENTRIES };
  }
}

function saveHistory(): void {
  try {
    if (!existsSync(HISTORY_DIR)) {
      mkdirSync(HISTORY_DIR, { recursive: true, mode: 0o700 });
    }
    
    const dataToSave = JSON.stringify(clipboardHistory);
    const encryptedData = encryptData(dataToSave);
    writeFileSync(HISTORY_FILE, encryptedData, { mode: 0o600 });
  } catch (error) {
    console.error('Failed to save clipboard history:', error);
  }
}

function generateContentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function createPreview(content: string, type: 'text' | 'image'): string {
  if (type === 'image') {
    return '[Image]';
  }
  return content.length > 100 ? content.substring(0, 100) + '...' : content;
}

async function addToHistory(type: 'text' | 'image', content: string): Promise<void> {
  if (isRateLimited()) {
    throw new Error('Rate limit exceeded');
  }
  
  if (content.length > MAX_ENTRY_SIZE) {
    throw new Error(`Content too large: ${content.length} bytes (max: ${MAX_ENTRY_SIZE})`);
  }
  
  const hash = generateContentHash(content);
  
  if (hash === lastClipboardHash) {
    return;
  }
  
  const entry: ClipboardHistoryEntry = {
    id: randomBytes(16).toString('hex'),
    timestamp: Date.now(),
    type,
    content,
    preview: createPreview(content, type),
    hash
  };
  
  // Validate entry before adding
  ClipboardEntrySchema.parse(entry);
  
  clipboardHistory.entries.unshift(entry);
  
  if (clipboardHistory.entries.length > clipboardHistory.maxEntries) {
    clipboardHistory.entries = clipboardHistory.entries.slice(0, clipboardHistory.maxEntries);
  }
  
  // Check total size
  const totalSize = JSON.stringify(clipboardHistory).length;
  if (totalSize > MAX_CONTENT_SIZE) {
    // Remove oldest entries until under limit
    while (JSON.stringify(clipboardHistory).length > MAX_CONTENT_SIZE && clipboardHistory.entries.length > 1) {
      clipboardHistory.entries.pop();
    }
  }
  
  lastClipboardHash = hash;
  saveHistory();
}

async function monitorClipboard(): Promise<void> {
  if (!monitoringActive) return;
  
  try {
    const hasImage = await checkClipboardForImage();
    
    if (hasImage) {
      const imagePath = await saveClipboardImageToTemp();
      const imageData = readFileSync(imagePath);
      const base64Content = imageData.toString('base64');
      
      if (existsSync(imagePath)) {
        unlinkSync(imagePath);
      }
      
      await addToHistory('image', base64Content);
    } else {
      const textContent = await readClipboardText();
      if (textContent.trim()) {
        await addToHistory('text', textContent.trim());
      }
    }
  } catch (error) {
    console.error('Clipboard monitoring error:', error);
  }
  
  setTimeout(monitorClipboard, MONITOR_INTERVAL);
}

function startMonitoring(): void {
  if (monitoringActive) return;
  monitoringActive = true;
  monitorClipboard();
}

function stopMonitoring(): void {
  monitoringActive = false;
}

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'read_clipboard',
        description: 'Read the current contents of the Windows clipboard',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'write_clipboard',
        description: 'Write text to the Windows clipboard',
        inputSchema: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'The text to write to the clipboard',
            },
          },
          required: ['text'],
        },
      },
      {
        name: 'get_clipboard_history',
        description: 'Get clipboard history entries',
        inputSchema: {
          type: 'object',
          properties: {
            limit: {
              type: 'number',
              description: 'Maximum number of entries to return (default: 20)',
            },
            type: {
              type: 'string',
              enum: ['text', 'image', 'all'],
              description: 'Filter by entry type (default: all)',
            },
          },
          required: [],
        },
      },
      {
        name: 'get_clipboard_entry',
        description: 'Get a specific clipboard history entry by ID',
        inputSchema: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'The ID of the clipboard entry to retrieve',
            },
          },
          required: ['id'],
        },
      },
      {
        name: 'clear_clipboard_history',
        description: 'Clear all clipboard history entries',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'start_clipboard_monitoring',
        description: 'Start monitoring clipboard changes',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'stop_clipboard_monitoring',
        description: 'Stop monitoring clipboard changes',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
    ],
  };
});

async function checkClipboardForImage(): Promise<boolean> {
  if (isRateLimited()) {
    return false;
  }
  
  try {
    const powershellScript = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::ContainsImage()';
    const encodedCommand = Buffer.from(powershellScript, 'utf16le').toString('base64');
    const { stdout } = await execAsync(`powershell -EncodedCommand ${encodedCommand}`);
    return stdout.trim() === 'True';
  } catch {
    return false;
  }
}

async function saveClipboardImageToTemp(): Promise<string> {
  if (isRateLimited()) {
    throw new Error('Rate limit exceeded');
  }
  
  const tempFileName = `clipboard_image_${randomBytes(8).toString('hex')}.png`;
  const tempPath = normalize(resolve(join(tmpdir(), tempFileName)));
  
  // Validate the temp path
  if (!validatePath(tempPath)) {
    throw new Error('Invalid temp path');
  }
  
  // Use -EncodedCommand to avoid injection
  const powershellScript = `
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    try {
      $img = [System.Windows.Forms.Clipboard]::GetImage()
      if ($img -ne $null) {
        $img.Save('${tempPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
        $img.Dispose()
        Write-Output 'Success'
      } else {
        Write-Output 'No image found'
      }
    } catch {
      Write-Output $_.Exception.Message
    }
  `;
  
  const encodedCommand = Buffer.from(powershellScript, 'utf16le').toString('base64');
  const powershellCommand = `powershell -EncodedCommand ${encodedCommand}`;
  
  const { stdout, stderr } = await execAsync(powershellCommand);
  if (stderr) {
    throw new Error(`PowerShell error: ${stderr}`);
  }
  if (stdout.trim() !== 'Success') {
    throw new Error(`Image save failed: ${stdout}`);
  }
  
  // Verify file was created and is reasonable size
  try {
    await access(tempPath, constants.R_OK);
    const stats = await import('fs').then(fs => fs.promises.stat(tempPath));
    if (stats.size > MAX_ENTRY_SIZE) {
      unlinkSync(tempPath);
      throw new Error('Image too large');
    }
  } catch (error) {
    throw new Error(`Failed to verify temp file: ${error}`);
  }
  
  return tempPath;
}

async function readClipboardText(): Promise<string> {
  if (isRateLimited()) {
    throw new Error('Rate limit exceeded');
  }
  
  try {
    const powershellScript = 'Get-Clipboard';
    const encodedCommand = Buffer.from(powershellScript, 'utf16le').toString('base64');
    const { stdout } = await execAsync(`powershell -EncodedCommand ${encodedCommand}`);
    
    if (stdout.length > MAX_ENTRY_SIZE) {
      throw new Error(`Clipboard content too large: ${stdout.length} bytes`);
    }
    
    return stdout;
  } catch (error) {
    throw new Error(`Failed to read clipboard: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeClipboardText(text: string): Promise<void> {
  if (isRateLimited()) {
    throw new Error('Rate limit exceeded');
  }
  
  if (text.length > MAX_ENTRY_SIZE) {
    throw new Error(`Text too large: ${text.length} bytes (max: ${MAX_ENTRY_SIZE})`);
  }
  
  try {
    const powershellScript = `Set-Clipboard -Value @'
${text}
'@`;
    const encodedCommand = Buffer.from(powershellScript, 'utf16le').toString('base64');
    await execAsync(`powershell -EncodedCommand ${encodedCommand}`);
  } catch (error) {
    throw new Error(`Failed to write clipboard: ${error instanceof Error ? error.message : String(error)}`);
  }
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'read_clipboard': {
        const hasImage = await checkClipboardForImage();
        
        if (hasImage) {
          try {
            const imagePath = await saveClipboardImageToTemp();
            const imageData = readFileSync(imagePath);
            
            // Clean up temp file
            if (existsSync(imagePath)) {
              unlinkSync(imagePath);
            }
            
            return {
              content: [
                {
                  type: 'image',
                  data: imageData.toString('base64'),
                  mimeType: 'image/png',
                },
              ],
            };
          } catch (imageError) {
            // Fall back to text if image handling fails
            const clipboardContent = await readClipboardText();
            return {
              content: [
                {
                  type: 'text',
                  text: `Clipboard contents:\n${clipboardContent}`,
                },
              ],
            };
          }
        } else {
          const clipboardContent = await readClipboardText();
          return {
            content: [
              {
                type: 'text',
                text: `Clipboard contents:\n${clipboardContent}`,
              },
            ],
          };
        }
      }

      case 'write_clipboard': {
        const { text } = args as { text: string };
        if (!text) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: No text provided to write to clipboard',
              },
            ],
            isError: true,
          };
        }
        
        await writeClipboardText(text);
        return {
          content: [
            {
              type: 'text',
              text: `Successfully wrote ${text.length} characters to clipboard`,
            },
          ],
        };
      }

      case 'get_clipboard_history': {
        const { limit = 20, type = 'all' } = args as { limit?: number; type?: 'text' | 'image' | 'all' };
        
        let filteredEntries = clipboardHistory.entries;
        if (type !== 'all') {
          filteredEntries = clipboardHistory.entries.filter(entry => entry.type === type);
        }
        
        const limitedEntries = filteredEntries.slice(0, limit);
        
        return {
          content: [
            {
              type: 'text',
              text: `Clipboard History (${limitedEntries.length} entries):\n\n` +
                limitedEntries.map(entry => {
                  const date = new Date(entry.timestamp).toLocaleString();
                  return `ID: ${entry.id}\nTime: ${date}\nType: ${entry.type}\nPreview: ${entry.preview}\n`;
                }).join('\n'),
            },
          ],
        };
      }

      case 'get_clipboard_entry': {
        const { id } = args as { id: string };
        
        const entry = clipboardHistory.entries.find(e => e.id === id);
        if (!entry) {
          return {
            content: [
              {
                type: 'text',
                text: `No clipboard entry found with ID: ${id}`,
              },
            ],
            isError: true,
          };
        }
        
        if (entry.type === 'image') {
          return {
            content: [
              {
                type: 'image',
                data: entry.content,
                mimeType: 'image/png',
              },
            ],
          };
        } else {
          return {
            content: [
              {
                type: 'text',
                text: `Clipboard Entry (${new Date(entry.timestamp).toLocaleString()}):\n${entry.content}`,
              },
            ],
          };
        }
      }

      case 'clear_clipboard_history': {
        clipboardHistory.entries = [];
        saveHistory();
        
        return {
          content: [
            {
              type: 'text',
              text: 'Clipboard history cleared successfully',
            },
          ],
        };
      }

      case 'start_clipboard_monitoring': {
        startMonitoring();
        
        return {
          content: [
            {
              type: 'text',
              text: 'Clipboard monitoring started',
            },
          ],
        };
      }

      case 'stop_clipboard_monitoring': {
        stopMonitoring();
        
        return {
          content: [
            {
              type: 'text',
              text: 'Clipboard monitoring stopped',
            },
          ],
        };
      }

      default:
        return {
          content: [
            {
              type: 'text',
              text: `Unknown tool: ${name}`,
            },
          ],
          isError: true,
        };
    }
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      isError: true,
    };
  }
});

async function runServer() {
  // Security warning for default key
  if (ENCRYPTION_MASTER_KEY === 'default-key-change-me') {
    console.error('WARNING: Using default encryption key! Set CLIPBOARD_ENCRYPTION_KEY environment variable for security.');
  }
  
  loadHistory();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Clipboard MCP server running on stdio');
}

runServer().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});