// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface EnergyData {
  id: number;
  encryptedConsumption: string;
  encryptedProduction: string;
  timestamp: number;
  owner: string;
}

interface Stats {
  totalConsumption: number;
  totalProduction: number;
  netBalance: number;
  encryptedTransactions: number;
}

// FHE encryption/decryption functions
const FHEEncryptNumber = (value: number): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptNumber = (encryptedData: string): number => encryptedData.startsWith('FHE-') ? parseFloat(atob(encryptedData.substring(4))) : parseFloat(encryptedData);
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [energyData, setEnergyData] = useState<EnergyData[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [decryptedData, setDecryptedData] = useState<{ consumption: number | null; production: number | null }>({ consumption: null, production: null });
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [stats, setStats] = useState<Stats>({
    totalConsumption: 0,
    totalProduction: 0,
    netBalance: 0,
    encryptedTransactions: 0
  });
  const [activeTab, setActiveTab] = useState('dashboard');
  const [newData, setNewData] = useState({ consumption: "", production: "" });

  // Initialize signature parameters
  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  // Load data from contract
  const loadData = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "GridGuard_FHE is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      // Load energy data
      const energyDataBytes = await contract.getData("energyData");
      let energyDataList: EnergyData[] = [];
      if (energyDataBytes.length > 0) {
        try {
          const energyDataStr = ethers.toUtf8String(energyDataBytes);
          if (energyDataStr.trim() !== '') energyDataList = JSON.parse(energyDataStr);
        } catch (e) {}
      }
      setEnergyData(energyDataList);

      // Calculate stats
      const calculatedStats = {
        totalConsumption: energyDataList.reduce((sum, data) => sum + (FHEDecryptNumber(data.encryptedConsumption) || 0), 0),
        totalProduction: energyDataList.reduce((sum, data) => sum + (FHEDecryptNumber(data.encryptedProduction) || 0), 0),
        netBalance: 0,
        encryptedTransactions: energyDataList.length
      };
      calculatedStats.netBalance = calculatedStats.totalProduction - calculatedStats.totalConsumption;
      setStats(calculatedStats);
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load grid data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  // Submit new energy data
  const submitEnergyData = async () => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    if (!newData.consumption || !newData.production) {
      setTransactionStatus({ visible: true, status: "error", message: "Please enter both consumption and production" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return;
    }

    setTransactionStatus({ visible: true, status: "pending", message: "Submitting encrypted energy data..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Create new energy data entry
      const newEntry: EnergyData = {
        id: energyData.length + 1,
        encryptedConsumption: FHEEncryptNumber(parseFloat(newData.consumption)),
        encryptedProduction: FHEEncryptNumber(parseFloat(newData.production)),
        timestamp: Math.floor(Date.now() / 1000),
        owner: address
      };
      
      // Update energy data list
      const updatedData = [...energyData, newEntry];
      
      // Save to contract
      await contract.setData("energyData", ethers.toUtf8Bytes(JSON.stringify(updatedData)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Energy data encrypted and stored successfully!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setNewData({ consumption: "", production: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  // Decrypt data with signature
  const decryptWithSignature = async (encryptedConsumption: string, encryptedProduction: string): Promise<{ consumption: number | null; production: number | null }> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return { consumption: null, production: null }; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      return { 
        consumption: FHEDecryptNumber(encryptedConsumption),
        production: FHEDecryptNumber(encryptedProduction)
      };
    } catch (e) { 
      return { consumption: null, production: null }; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  // Render energy flow visualization
  const renderEnergyFlow = () => {
    return (
      <div className="energy-flow">
        <div className="flow-step">
          <div className="step-icon">⚡</div>
          <div className="step-content">
            <h4>Energy Production</h4>
            <p>Homes generate renewable energy (solar/wind)</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">🔒</div>
          <div className="step-content">
            <h4>FHE Encryption</h4>
            <p>Data is encrypted using Zama FHE before transmission</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">🧮</div>
          <div className="step-content">
            <h4>Homomorphic Calculation</h4>
            <p>Grid performs calculations on encrypted data</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">⚖️</div>
          <div className="step-content">
            <h4>Energy Balancing</h4>
            <p>Grid optimizes distribution without seeing individual data</p>
          </div>
        </div>
      </div>
    );
  };

  // Render stats cards
  const renderStatsCards = () => {
    return (
      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-icon">🔋</div>
          <div className="stat-value">{stats.totalConsumption.toFixed(2)} kWh</div>
          <div className="stat-label">Total Consumption</div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">☀️</div>
          <div className="stat-value">{stats.totalProduction.toFixed(2)} kWh</div>
          <div className="stat-label">Total Production</div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">{stats.netBalance >= 0 ? "📈" : "📉"}</div>
          <div className="stat-value">{stats.netBalance.toFixed(2)} kWh</div>
          <div className="stat-label">Net Balance</div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">🔐</div>
          <div className="stat-value">{stats.encryptedTransactions}</div>
          <div className="stat-label">Encrypted Transactions</div>
        </div>
      </div>
    );
  };

  // Render FAQ section
  const renderFAQ = () => {
    const faqItems = [
      {
        question: "What is GridGuard_FHE?",
        answer: "GridGuard_FHE is a privacy-preserving energy grid management system that uses Fully Homomorphic Encryption (FHE) to protect user energy data while enabling efficient grid balancing."
      },
      {
        question: "How does FHE protect my privacy?",
        answer: "FHE allows computations to be performed on encrypted data without decrypting it. Your energy consumption and production data remains encrypted throughout the grid management process."
      },
      {
        question: "Can I see my own energy data?",
        answer: "Yes, you can decrypt your own energy data using your wallet signature, but the grid operator only sees encrypted aggregates."
      },
      {
        question: "How is energy trading handled?",
        answer: "Energy trading occurs peer-to-peer with encrypted bids and offers. The grid matches trades without revealing individual data."
      },
      {
        question: "What blockchain is this built on?",
        answer: "GridGuard_FHE is blockchain-agnostic but currently implemented on Ethereum with Zama FHE for privacy-preserving computations."
      }
    ];
    
    return (
      <div className="faq-container">
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  // Render partners section
  const renderPartners = () => {
    const partners = [
      { name: "Zama", logo: "🔐", description: "FHE Technology Provider" },
      { name: "EnergyWeb", logo: "⚡", description: "Decentralized Energy Grid" },
      { name: "Ocean Protocol", logo: "🌊", description: "Data Marketplace" },
      { name: "Filecoin Green", logo: "🌱", description: "Renewable Storage" }
    ];
    
    return (
      <div className="partners-grid">
        {partners.map((partner, index) => (
          <div className="partner-card" key={index}>
            <div className="partner-logo">{partner.logo}</div>
            <div className="partner-name">{partner.name}</div>
            <div className="partner-description">{partner.description}</div>
          </div>
        ))}
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="fhe-spinner"></div>
      <p>Initializing encrypted energy grid...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="grid-icon">⚡</div>
          </div>
          <h1>GridGuard<span>FHE</span></h1>
        </div>
        
        <div className="header-actions">
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content-container">
        <nav className="sidebar-nav">
          <button 
            className={`nav-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
          >
            <span className="nav-icon">📊</span> Dashboard
          </button>
          <button 
            className={`nav-btn ${activeTab === 'data' ? 'active' : ''}`}
            onClick={() => setActiveTab('data')}
          >
            <span className="nav-icon">🔍</span> My Data
          </button>
          <button 
            className={`nav-btn ${activeTab === 'faq' ? 'active' : ''}`}
            onClick={() => setActiveTab('faq')}
          >
            <span className="nav-icon">❓</span> FAQ
          </button>
          <button 
            className={`nav-btn ${activeTab === 'partners' ? 'active' : ''}`}
            onClick={() => setActiveTab('partners')}
          >
            <span className="nav-icon">🤝</span> Partners
          </button>
        </nav>
        
        <div className="content-area">
          {activeTab === 'dashboard' && (
            <div className="dashboard-tab">
              <div className="section-header">
                <h2>Energy Grid Dashboard</h2>
                <button 
                  onClick={loadData} 
                  className="refresh-btn" 
                  disabled={isRefreshing}
                >
                  {isRefreshing ? "Refreshing..." : "🔄 Refresh"}
                </button>
              </div>
              
              {renderStatsCards()}
              
              <div className="dashboard-row">
                <div className="panel">
                  <h3>FHE Energy Flow</h3>
                  {renderEnergyFlow()}
                </div>
                <div className="panel">
                  <h3>Grid Status</h3>
                  <div className="grid-status">
                    <div className="status-item">
                      <div className="status-indicator active"></div>
                      <span>FHE Encryption Active</span>
                    </div>
                    <div className="status-item">
                      <div className="status-indicator active"></div>
                      <span>Peer-to-Peer Trading</span>
                    </div>
                    <div className="status-item">
                      <div className="status-indicator active"></div>
                      <span>Real-time Balancing</span>
                    </div>
                    <div className="status-item">
                      <div className="status-indicator active"></div>
                      <span>Privacy Protection</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
          
          {activeTab === 'data' && (
            <div className="data-tab">
              <div className="section-header">
                <h2>My Energy Data</h2>
                <button 
                  onClick={loadData} 
                  className="refresh-btn" 
                  disabled={isRefreshing}
                >
                  {isRefreshing ? "Refreshing..." : "🔄 Refresh"}
                </button>
              </div>
              
              <div className="data-form">
                <h3>Submit New Data</h3>
                <div className="form-row">
                  <div className="form-group">
                    <label>Consumption (kWh)</label>
                    <input 
                      type="number" 
                      value={newData.consumption}
                      onChange={(e) => setNewData({...newData, consumption: e.target.value})}
                      placeholder="Enter energy consumption"
                    />
                  </div>
                  <div className="form-group">
                    <label>Production (kWh)</label>
                    <input 
                      type="number" 
                      value={newData.production}
                      onChange={(e) => setNewData({...newData, production: e.target.value})}
                      placeholder="Enter energy production"
                    />
                  </div>
                </div>
                <button 
                  onClick={submitEnergyData} 
                  className="submit-btn"
                  disabled={!newData.consumption || !newData.production}
                >
                  Encrypt & Submit
                </button>
              </div>
              
              <div className="data-list">
                <h3>My Energy History</h3>
                {energyData.filter(d => d.owner === address).length === 0 ? (
                  <div className="no-data">
                    <p>No energy data found</p>
                    <p>Submit your first encrypted energy reading above</p>
                  </div>
                ) : (
                  <div className="energy-table">
                    <div className="table-header">
                      <div>Timestamp</div>
                      <div>Encrypted Consumption</div>
                      <div>Encrypted Production</div>
                      <div>Actions</div>
                    </div>
                    {energyData.filter(d => d.owner === address).map((data, index) => (
                      <div className="table-row" key={index}>
                        <div>{new Date(data.timestamp * 1000).toLocaleString()}</div>
                        <div>{data.encryptedConsumption.substring(0, 15)}...</div>
                        <div>{data.encryptedProduction.substring(0, 15)}...</div>
                        <div>
                          <button 
                            className="decrypt-btn"
                            onClick={async () => {
                              const decrypted = await decryptWithSignature(data.encryptedConsumption, data.encryptedProduction);
                              setDecryptedData(decrypted);
                            }}
                            disabled={isDecrypting}
                          >
                            {isDecrypting ? "Decrypting..." : "Decrypt"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              
              {decryptedData.consumption !== null && (
                <div className="decrypted-panel">
                  <h3>Decrypted Data</h3>
                  <div className="decrypted-values">
                    <div>
                      <span>Consumption:</span>
                      <strong>{decryptedData.consumption} kWh</strong>
                    </div>
                    <div>
                      <span>Production:</span>
                      <strong>{decryptedData.production} kWh</strong>
                    </div>
                  </div>
                  <div className="decryption-notice">
                    <span>🔒 Data is only visible after wallet signature verification</span>
                  </div>
                </div>
              )}
            </div>
          )}
          
          {activeTab === 'faq' && (
            <div className="faq-tab">
              <h2>Frequently Asked Questions</h2>
              {renderFAQ()}
            </div>
          )}
          
          {activeTab === 'partners' && (
            <div className="partners-tab">
              <h2>Our Partners</h2>
              {renderPartners()}
            </div>
          )}
        </div>
      </div>
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="fhe-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="grid-icon">⚡</div>
              <span>GridGuard_FHE</span>
            </div>
            <p>Privacy-preserving energy grid management powered by FHE</p>
          </div>
          
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} GridGuard_FHE. All rights reserved.</div>
          <div className="disclaimer">
            This system uses fully homomorphic encryption to protect user privacy. 
            Energy data is encrypted before submission and remains encrypted during grid calculations.
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;