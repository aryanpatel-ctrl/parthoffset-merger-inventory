import React from "react";
import IconOnlyProvider from "./IconOnlyContext";
import { UserProvider } from "./UserContext";
import { NotificationProvider } from "./NotificationContext";
import { BreadCumbProvider } from "./BreadcumbContext";
import ThemeProvider from "./ThemeContext";
import { ApiCallProvider } from "./ApiCallContext";
import { LoaderProvider } from "./LaderContext";
import { CompanyProvider } from "./CompanyContext";
import { MasterDataProvider } from "./MasterDataContext";

const MasterContextProvider = ({ children }) => (
  <ThemeProvider>
    <LoaderProvider>
      <ApiCallProvider>
        <IconOnlyProvider>
          <UserProvider>
            <CompanyProvider>
              <NotificationProvider>
                <MasterDataProvider>
                  <BreadCumbProvider>
                    {children}
                  </BreadCumbProvider>
                </MasterDataProvider>
              </NotificationProvider>
            </CompanyProvider>
          </UserProvider>
        </IconOnlyProvider>
      </ApiCallProvider>
    </LoaderProvider>
  </ThemeProvider>
);

export default MasterContextProvider;
