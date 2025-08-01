#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { exec } from 'child_process';
import { promisify } from 'util';
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir, homedir } from 'os';
import { createHash } from 'crypto';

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

const HISTORY_DIR = join(homedir(), 'AppData', 'Roaming', 'clipboard-mcp-server');
const HISTORY_FILE = join(HISTORY_DIR, 'history.json');
const MAX_HISTORY_ENTRIES = 100;
const MONITOR_INTERVAL = 2000;

let clipboardHistory: ClipboardHistory = { entries: [], maxEntries: MAX_HISTORY_ENTRIES };
let lastClipboardHash = '';
let monitoringActive = false;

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

function loadHistory(): void {
  try {
    if (!existsSync(HISTORY_DIR)) {
      mkdirSync(HISTORY_DIR, { recursive: true });
    }
    
    if (existsSync(HISTORY_FILE)) {
      const data = readFileSync(HISTORY_FILE, 'utf8');
      clipboardHistory = JSON.parse(data);
    }
  } catch (error) {
    console.error('Failed to load clipboard history:', error);
    clipboardHistory = { entries: [], maxEntries: MAX_HISTORY_ENTRIES };
  }
}

function saveHistory(): void {
  try {
    if (!existsSync(HISTORY_DIR)) {
      mkdirSync(HISTORY_DIR, { recursive: true });
    }
    writeFileSync(HISTORY_FILE, JSON.stringify(clipboardHistory, null, 2));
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
  const hash = generateContentHash(content);
  
  if (hash === lastClipboardHash) {
    return;
  }
  
  const entry: ClipboardHistoryEntry = {
    id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
    timestamp: Date.now(),
    type,
    content,
    preview: createPreview(content, type),
    hash
  };
  
  clipboardHistory.entries.unshift(entry);
  
  if (clipboardHistory.entries.length > clipboardHistory.maxEntries) {
    clipboardHistory.entries = clipboardHistory.entries.slice(0, clipboardHistory.maxEntries);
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
  try {
    const { stdout } = await execAsync('powershell -command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::ContainsImage()"');
    return stdout.trim() === 'True';
  } catch {
    return false;
  }
}

async function saveClipboardImageToTemp(): Promise<string> {
  const tempPath = join(tmpdir(), `clipboard_image_${Date.now()}.png`);
  const escapedPath = tempPath.replace(/\\/g, '\\\\');
  const powershellCommand = `powershell -command "Add-Type -AssemblyName System.Drawing; Add-Type -AssemblyName System.Windows.Forms; try { \\$img = [System.Windows.Forms.Clipboard]::GetImage(); if (\\$img -ne \\$null) { \\$img.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png); \\$img.Dispose(); Write-Output 'Success' } else { Write-Output 'No image found' } } catch { Write-Output \\$_.Exception.Message }"`;
  
  const { stdout, stderr } = await execAsync(powershellCommand);
  if (stderr) {
    throw new Error(`PowerShell error: ${stderr}`);
  }
  if (stdout.trim() !== 'Success') {
    throw new Error(`Image save failed: ${stdout}`);
  }
  return tempPath;
}

async function readClipboardText(): Promise<string> {
  try {
    const { stdout } = await execAsync('powershell -command "Get-Clipboard"');
    return stdout;
  } catch (error) {
    throw new Error(`Failed to read clipboard: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeClipboardText(text: string): Promise<void> {
  try {
    const escapedText = text.replace(/'/g, "''").replace(/"/g, '""');
    await execAsync(`powershell -command "Set-Clipboard -Value '${escapedText}'"`);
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
  loadHistory();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Clipboard MCP server running on stdio');
}

runServer().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});